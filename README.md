# Kora Studio • Servidor WhatsApp 24/7 (Código QR + Gemini)

Servidor autónomo para WhatsApp con conexión mediante **Código QR (Baileys)** y respuestas automáticas inteligentes con **Gemini 3.8 Flash**, diseñado para ejecutarse 24/7 en **Render (Plan Free)** y mantenerse despierto con **UptimeRobot**.

---

## Características
- **Sin Meta Developers**: No necesitas cuentas de Facebook Developers, ni tarjetas de crédito, ni tokens de Meta.
- **Escaneo QR Visual**: Al abrir la URL del servidor, te muestra el código QR de WhatsApp Web para escanear desde tu teléfono.
- **Respuestas con Gemini 3.8 Flash**: Genera respuestas naturales y persuasivas.
- **Saludo por Horario**: Identifica si es mañana, tarde o noche (*¡Buenos días!*, *¡Buenas tardes!*, *¡Buenas noches!*) para enganchar al cliente en su primer mensaje.
- **Monitoreo `/ping`**: Endpoint dedicado para UptimeRobot que previene el modo reposo de Render cada 5 minutos.

---

## Despliegue en Render
1. Ve a [render.com](https://render.com) e inicia sesión con tu cuenta de GitHub.
2. Haz clic en **New + → Web Service**.
3. Selecciona el repositorio `korastudio36-crypto/kora-whatsapp-qr-bot`.
4. Configuración:
   - **Name**: `kora-whatsapp-qr-bot`
   - **Environment**: `Node`
   - **Build Command**: `npm install`
   - **Start Command**: `npm start`
   - **Instance Type**: `Free` ($0/mes)
5. **Variables de entorno (Environment Variables)**:
   - `GEMINI_API_KEY`: Tu clave de Google AI Studio.
   - `GEMINI_MODEL`: `gemini-3.8-flash`
   - `SYSTEM_PROMPT`: (Opcional) El prompt o catálogo de tu negocio.
6. Pulsa **Create Web Service**.

---

## Configuración en UptimeRobot (Para que no se apague)
1. Ve a [uptimerobot.com](https://uptimerobot.com) (Cuenta gratuita).
2. Pulsa **+ Add New Monitor**.
3. **Monitor Type**: `HTTP(s)`
4. **Friendly Name**: `Kora WhatsApp 24/7`
5. **URL (or IP)**: `https://TU-APP-EN-RENDER.onrender.com/ping`
6. **Monitoring Interval**: `5 minutes`
7. Pulsa **Create Monitor**. ¡Listo! Render nunca entrará en suspensión.
