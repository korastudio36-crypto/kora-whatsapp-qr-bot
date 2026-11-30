const express = require("express");
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
} = require("@whiskeysockets/baileys");
const pino = require("pino");
const QRCode = require("qrcode");
const path = require("path");
const fs = require("fs");

const app = express();
app.use(express.json());

const PORT = process.env.PORT || 3000;
const AI_PROVIDER = process.env.AI_PROVIDER || (process.env.GROQ_API_KEY ? "groq" : "gemini");
const GROQ_API_KEY = process.env.GROQ_API_KEY || "";
const GROQ_MODEL = process.env.GROQ_MODEL || "qwen/qwen3.8-27b";
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || "";
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.8-flash-lite";
const SUPABASE_URL = process.env.SUPABASE_URL || "https://jdouwkmrewevbtskybsu.supabase.co";
const SUPABASE_KEY = process.env.SUPABASE_KEY || "sb_publishable_KIgCyxdJeHy36BLCXdrd9w_a_7DEhjy";
const SYSTEM_PROMPT =
  process.env.SYSTEM_PROMPT ||
  `Eres el asistente virtual oficial de Kora Studio por WhatsApp.
Tu misión es responder de forma rápida, directa y con gran enganche comercial.

REGLAS DE ORO:
1. Respuestas cortas y ágiles: Máximo 2 o 3 líneas claras. Evita párrafos largos.
2. Información de precios clara:
   - Setup completo: Catálogo web interactivo + WhatsApp Business CRM + Cartel QR (desde 550 Bs).
   - Mantenimiento mensual opcional: 150 Bs/mes.
3. GRAN ENGANCHE: Termina siempre con una pregunta de cierre persuasiva que invite al cliente a responder (ej: "¿Para qué tipo de negocio buscas el catálogo?", "¿Te gustaría ver una demo de cómo queda en el celular?").
4. CERO REPETICIÓN: Si ya saludaste antes, jamás vuelvas a decir Hola ni presentarte. Ve directo a la respuesta.`;

let qrCodeDataURL = "";
let isConnected = false;
let userPhone = "";
let sock = null;

// Historial de conversación por chat (para que la IA continúe el hilo y no repita saludos)
const chatHistories = new Map();
// Buffer de mensajes para agrupar mensajes seguidos del mismo cliente (Anti-Spam / Debounce)
const pendingMessages = new Map();
const pendingTimers = new Map();

function getGreeting() {
  const h = new Date().getHours();
  if (h >= 5 && h < 12) return "¡Buenos días!";
  if (h >= 12 && h < 19) return "¡Buenas tardes!";
  return "¡Buenas noches!";
}

async function callAI(jid, userText) {
  const history = chatHistories.get(jid) || [];
  const isFirst = history.length === 0;
  const greetingInstruction = isFirst
    ? `[INSTRUCCIÓN PRIMER MENSAJE]: Inicia tu respuesta exactamente con "${getGreeting()}" y engancha amablemente al cliente.\n`
    : `[INSTRUCCIÓN DE CONTINUIDAD]: Ya saludaste antes. NO vuelvas a decir Hola ni Buenos días/tardes/noches. Continúa la conversación de forma natural.\n`;

  // 1. Si está configurado Groq (Llama 3 de Meta)
  if (GROQ_API_KEY && (AI_PROVIDER === "groq" || !GEMINI_API_KEY)) {
    const groqKeys = GROQ_API_KEY.split(/[\n,;]+/).map((k) => k.trim()).filter(Boolean);
    const messages = [
      { role: "system", content: SYSTEM_PROMPT },
      ...history.slice(-6).map((h) => ({ role: h.role === "model" ? "assistant" : "user", content: h.parts[0].text })),
      { role: "user", content: `${greetingInstruction}${userText}` },
    ];

    for (let i = 0; i < groqKeys.length; i++) {
      try {
        const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${groqKeys[i]}`,
          },
          body: JSON.stringify({
            model: GROQ_MODEL,
            messages,
            temperature: 0.6,
            max_tokens: 450,
          }),
        });
        const data = await res.json();
        if (res.ok && data.choices?.[0]?.message?.content) {
          const replyText = data.choices[0].message.content;
          history.push({ role: "user", parts: [{ text: userText }] });
          history.push({ role: "model", parts: [{ text: replyText }] });
          chatHistories.set(jid, history.slice(-8));
          return replyText;
        }
      } catch (err) {
        console.error(`Error con Groq clave #${i + 1}:`, err.message);
      }
    }
  }

  // 2. Fallback a Google Gemini
  if (GEMINI_API_KEY) {
    const keys = GEMINI_API_KEY.split(/[\n,;]+/).map((k) => k.trim()).filter(Boolean);
    const contents = [
      ...history.slice(-6),
      { role: "user", parts: [{ text: `${greetingInstruction}${userText}` }] },
    ];

    for (let i = 0; i < keys.length; i++) {
      try {
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${keys[i]}`;
        const res = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            system_instruction: { parts: [{ text: SYSTEM_PROMPT }] },
            contents,
            generationConfig: { maxOutputTokens: 250, temperature: 0.6 },
          }),
        });
        const data = await res.json();
        if (res.ok && data.candidates?.[0]?.content?.parts?.[0]?.text) {
          const replyText = data.candidates[0].content.parts[0].text;
          history.push({ role: "user", parts: [{ text: userText }] });
          history.push({ role: "model", parts: [{ text: replyText }] });
          chatHistories.set(jid, history.slice(-8));
          return replyText;
        }
      } catch (err) {
        console.error(`Error con Gemini clave #${i + 1}:`, err.message);
      }
    }
  }

  return null;
}

async function connectToWhatsApp() {
  const authDir = path.join(__dirname, "auth_info_baileys");
  if (!fs.existsSync(authDir)) fs.mkdirSync(authDir, { recursive: true });

  const { state, saveCreds } = await useMultiFileAuthState(authDir);
  const { version } = await fetchLatestBaileysVersion();

  sock = makeWASocket({
    version,
    auth: state,
    logger: pino({ level: "silent" }),
    printQRInTerminal: true,
    browser: ["Kora Studio Bot", "Chrome", "122.0.0.0"],
    syncFullHistory: false,
    keepAliveIntervalMs: 25000,
    connectTimeoutMs: 60000,
    defaultQueryTimeoutMs: 60000,
    markOnlineOnConnect: true,
  });

  sock.ev.on("creds.update", saveCreds);

  sock.ev.on("connection.update", async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      qrCodeDataURL = await QRCode.toDataURL(qr);
      console.log("--> Nuevo Código QR generado para WhatsApp Web");
    }

    if (connection === "close") {
      const shouldReconnect =
        lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
      isConnected = false;
      userPhone = "";
      console.log("Conexión cerrada. Reconectando:", shouldReconnect);
      if (shouldReconnect) {
        setTimeout(connectToWhatsApp, 5000);
      }
    } else if (connection === "open") {
      isConnected = true;
      qrCodeDataURL = "";
      userPhone = sock.user?.id ? sock.user.id.split(":")[0] : "Conectado";
      console.log("WhatsApp Conectado 24/7 con éxito como:", userPhone);
    }
  });

  sock.ev.on("messages.upsert", async (m) => {
    if (m.type !== "notify") return;
    for (const msg of m.messages) {
      if (msg.key.fromMe) continue;
      const jid = msg.key.remoteJid;
      if (!jid || jid.endsWith("@g.us") || jid === "status@broadcast") continue;

      const text =
        msg.message?.conversation ||
        msg.message?.extendedTextMessage?.text ||
        "";
      if (!text.trim()) continue;

      console.log(`[Mensaje recibido de ${jid}]: ${text}`);

      // Agrupar mensajes seguidos (Debounce de 4 segundos para no responder a cada rato)
      const prev = pendingMessages.get(jid) || [];
      prev.push(text.trim());
      pendingMessages.set(jid, prev);

      if (pendingTimers.has(jid)) {
        clearTimeout(pendingTimers.get(jid));
      }

      const timer = setTimeout(async () => {
        const combinedText = (pendingMessages.get(jid) || []).join("\n");
        pendingMessages.delete(jid);
        pendingTimers.delete(jid);
        if (!combinedText) return;

        try {
          await sock.sendPresenceUpdate("composing", jid);
          await new Promise((r) => setTimeout(r, 2500));

          const reply = await callAI(jid, combinedText);
          if (reply) {
            await sock.sendMessage(jid, { text: reply });
            console.log(`[Respondido a ${jid}]: ${reply.slice(0, 60)}...`);

            // Sincronizar en tiempo real con Supabase para que aparezca en el Panel Maestro
            try {
              const cleanPhone = jid.split("@")[0];
              await fetch(`${SUPABASE_URL}/rest/v1/kora_wa_messages`, {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  apikey: SUPABASE_KEY,
                  Authorization: `Bearer ${SUPABASE_KEY}`,
                  Prefer: "return=minimal",
                },
                body: JSON.stringify([
                  {
                    id: "in-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6),
                    from_phone: cleanPhone,
                    customer_name: `WhatsApp (+${cleanPhone})`,
                    message_text: combinedText,
                    direction: "inbound",
                    status: "bot_handled",
                    bot_handled: true,
                    created_at: new Date().toISOString(),
                  },
                  {
                    id: "out-" + (Date.now() + 1) + "-" + Math.random().toString(36).slice(2, 6),
                    from_phone: cleanPhone,
                    customer_name: "Kora Studio (Bot)",
                    message_text: reply,
                    direction: "outbound",
                    status: "sent",
                    bot_handled: true,
                    created_at: new Date().toISOString(),
                  },
                ]),
              });
            } catch (syncErr) {
              // Silencioso si no hay internet hacia Supabase
            }
          }
          await sock.sendPresenceUpdate("paused", jid);
        } catch (err) {
          console.error("Error enviando respuesta:", err.message);
        }
      }, 4000);

      pendingTimers.set(jid, timer);
    }
  });
}

// ─── RUTAS DEL SERVIDOR WEB ───

// Endpoint para obtener todos los chats activos del WhatsApp conectado
app.get("/api/chats", async (req, res) => {
  if (!isConnected || !sock) {
    return res.status(200).json({ ok: false, connected: false, chats: [] });
  }

  try {
    const chats = [];
    for (const [jid, history] of chatHistories.entries()) {
      const cleanPhone = jid.split("@")[0];
      const last = history[history.length - 1];
      chats.push({
        jid,
        phone: cleanPhone,
        name: `Cliente (+${cleanPhone})`,
        lastMessage: last?.parts?.[0]?.text || "",
        lastTime: new Date().toISOString(),
        unread: false,
        messages: history.map((h, i) => ({
          id: `${jid}-${i}`,
          direction: h.role === "model" ? "outbound" : "inbound",
          message_text: h.parts?.[0]?.text || "",
          created_at: new Date().toISOString(),
          bot_handled: h.role === "model",
        })),
      });
    }

    res.status(200).json({ ok: true, connected: true, chats });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Endpoint para enviar mensajes directamente por WhatsApp desde el Panel Maestro
app.post("/api/send", async (req, res) => {
  if (!isConnected || !sock) {
    return res.status(400).json({ ok: false, error: "WhatsApp no está conectado en el servidor." });
  }

  const { toPhone, text } = req.body;
  if (!toPhone || !text) {
    return res.status(400).json({ ok: false, error: "Falta toPhone o text." });
  }

  try {
    const cleanNumber = toPhone.replace(/\D/g, "");
    const jid = `${cleanNumber}@s.whatsapp.net`;

    await sock.sendMessage(jid, { text });

    // Guardar en historial en memoria
    const history = chatHistories.get(jid) || [];
    history.push({ role: "model", parts: [{ text }] });
    chatHistories.set(jid, history.slice(-10));

    // Guardar en Supabase para persistencia
    try {
      await fetch(`${SUPABASE_URL}/rest/v1/kora_wa_messages`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: SUPABASE_KEY,
          Authorization: `Bearer ${SUPABASE_KEY}`,
          Prefer: "return=minimal",
        },
        body: JSON.stringify([
          {
            id: "out-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6),
            from_phone: cleanNumber,
            customer_name: "Kora Studio (Panel)",
            message_text: text,
            direction: "outbound",
            status: "sent",
            bot_handled: false,
            created_at: new Date().toISOString(),
          },
        ]),
      });
    } catch {}

    res.status(200).json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Endpoint para pausar/reanudar el bot en un chat específico
const pausedJids = new Set();
app.post("/api/toggle-pause", (req, res) => {
  const { jid } = req.body;
  if (!jid) return res.status(400).json({ ok: false, error: "Falta jid" });
  if (pausedJids.has(jid)) {
    pausedJids.delete(jid);
  } else {
    pausedJids.add(jid);
  }
  res.status(200).json({ ok: true, paused: pausedJids.has(jid) });
});

app.get("/ping", (req, res) => {
  res.status(200).json({
    status: "ok",
    connected: isConnected,
    timestamp: new Date().toISOString(),
  });
});

app.get("/", (req, res) => {
  res.send(`
    <!DOCTYPE html>
    <html lang="es">
    <head>
      <meta charset="UTF-8">
      <title>Kora Studio • Servidor WhatsApp 24/7</title>
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <style>
        body { background: #0c0d0e; color: #f4f4f5; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 20px; box-sizing: border-box; }
        .card { background: #141518; border: 1px solid rgba(255,255,255,0.1); border-radius: 20px; padding: 32px; max-width: 440px; width: 100%; text-align: center; box-shadow: 0 20px 40px rgba(0,0,0,0.5); }
        .logo { font-size: 28px; font-weight: 900; letter-spacing: -0.5px; margin-bottom: 4px; }
        .logo span { color: #10b981; }
        .subtitle { color: #a1a1aa; font-size: 13px; margin-bottom: 24px; }
        .badge { display: inline-flex; align-items: center; gap: 6px; padding: 6px 14px; border-radius: 99px; font-size: 12px; font-weight: 700; margin-bottom: 20px; }
        .connected { background: rgba(16, 185, 129, 0.15); color: #34d399; border: 1px solid rgba(16, 185, 129, 0.3); }
        .waiting { background: rgba(245, 158, 11, 0.15); color: #fbbf24; border: 1px solid rgba(245, 158, 11, 0.3); }
        .qr-box { background: white; padding: 16px; border-radius: 16px; display: inline-block; margin-bottom: 20px; }
        .qr-box img { width: 220px; height: 220px; display: block; }
        .info { font-size: 12px; color: #71717a; line-height: 1.5; margin-top: 16px; }
        .btn-refresh { background: #27272a; color: white; border: none; padding: 8px 16px; border-radius: 8px; font-size: 12px; cursor: pointer; margin-top: 12px; }
        .btn-refresh:hover { background: #3f3f46; }
      </style>
    </head>
    <body>
      <div class="card">
        <div class="logo">KORA <span>STUDIO</span></div>
        <div class="subtitle">Servidor WhatsApp 24/7 en la Nube</div>

        ${
          isConnected
            ? `<div class="badge connected">🟢 Conectado: +${userPhone}</div>
               <p style="font-size:14px; color:#e4e4e7;">Tu Bot con <strong>${GEMINI_MODEL}</strong> está respondiendo chats en tiempo real con memoria de conversación.</p>
               <p class="info">UptimeRobot monitorea este servidor vía <code>/ping</code> para evitar que se apague.</p>`
            : qrCodeDataURL
            ? `<div class="badge waiting">🟡 Esperando Escaneo QR</div>
               <div class="qr-box"><img src="${qrCodeDataURL}" alt="Escanear Código QR WhatsApp"></div>
               <p style="font-size:13px; color:#e4e4e7;">Abre WhatsApp en tu celular &rarr; Dispositivos vinculados &rarr; Escanear código QR</p>
               <button class="btn-refresh" onclick="location.reload()">↻ Actualizar QR</button>`
            : `<div class="badge waiting">⏳ Iniciando motor de WhatsApp...</div>
               <p class="info">Generando código QR, por favor recarga en unos segundos.</p>
               <button class="btn-refresh" onclick="location.reload()">↻ Recargar</button>`
        }

        <div class="info">
          Powered by Gemini 3.8 Flash • Render + UptimeRobot (100% Gratis)
        </div>
      </div>
    </body>
    </html>
  `);
});

app.listen(PORT, () => {
  console.log(`Servidor Kora WhatsApp QR corriendo en el puerto ${PORT}`);
  connectToWhatsApp();
});
