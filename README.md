# Car Advisor Bot - Full Stack

Proyecto integrado con:
- `frontend/` React + Vite
- `backend/` Node.js + Express + Sequelize + JWT
- `bot/` FastAPI (servicio conversacional) integrado al backend via token de servicio

## Arquitectura

- El `backend` es la fuente unica de verdad para CRM, inventario, FAQs, promociones y KPIs.
- El `frontend` consume solo endpoints del backend.
- El `bot` mantiene `/chat`, pero reporta eventos de conversacion al backend con token permanente revocable.
- Aislamiento estricto por usuario: cada cuenta solo ve sus propios datos.

## Mapa rapido del backend (funciones y responsabilidades)

Para facilitar mantenimiento, el backend esta organizado por capas. Estos son los archivos clave y lo que hace cada bloque de funciones:

- `backend/src/server.js`
  - `start()`: inicializa DB (`authenticate` + `sync`) y levanta HTTP listener.
- `backend/src/app.js`
  - `normalizeOrigin()`: estandariza origins para validacion CORS.
  - Configuracion Express: `helmet`, `cors`, `express.json` (incluye `rawBody` para firmas), `morgan`, rate limit de auth y registro de rutas.
- `backend/src/middlewares/auth.js`
  - `getBearer()`: extrae token Bearer desde headers.
  - `requireUserAuth()`: autentica JWT de usuario y adjunta `req.auth`.
  - `requireServiceToken()`: valida token de servicio (hash en DB), actualiza `lastUsedAt`, adjunta `req.auth`.
  - `requireUserOrServiceAuth()`: fallback dual (usuario -> servicio).
- `backend/src/middlewares/verifyWcSignature.js`
  - `toMillis()`: normaliza timestamp webhook.
  - `safeCompareHex()`: comparacion HMAC en tiempo constante.
  - `readRawBody()`: obtiene payload crudo para firma.
  - `verifyWcSignature()`: valida firma y timestamp base en `req.wc`.
- `backend/src/middlewares/antiReplayWindow.js`
  - `antiReplayWindow()`: rechaza webhooks con drift temporal fuera de ventana.
- `backend/src/middlewares/errorHandler.js`
  - `notFoundHandler()`: respuesta 404 uniforme.
  - `errorHandler()`: salida JSON estandar para errores de negocio/infra.
- `backend/src/middlewares/validate.js`
  - `validate(schema)`: validacion Zod centralizada de `body`, `params`, `query`.
- `backend/src/controllers/botConversationController.js`
  - `botResetConversation()`: reenvia reset de sesion al motor FastAPI (`/reset`).
  - `botUpsertConversation()`: recibe evento de chat y delega persistencia al servicio de conversaciones.
- `backend/src/services/botEngineClient.js`
  - `runBotChat()`: llama `/chat` del bot engine y normaliza salida (texto/imagen) para canales externos.

### Controladores del backend (todos documentados en código)

- `authController.js`: registro/login de usuario y ciclo de service tokens.
- `accountController.js`: perfil de cuenta/negocio y eliminación de cuenta con confirmación.
- `clientsController.js`: CRUD básico de leads/clientes.
- `conversationsController.js`: listado de conversaciones y timeline de mensajes.
- `dashboardController.js`: agregación de KPIs para panel principal.
- `vehiclesController.js`: inventario, filtros e imágenes de vehículos.
- `financingController.js`: planes, requisitos y relaciones plan-vehículo.
- `promotionController.js`: CRUD y activación de promociones.
- `faqController.js`: CRUD de FAQs operativas del bot.
- `integrationsController.js`: integraciones por canal + credenciales cifradas.
- `botSettingsController.js`: lectura/edición de configuración del bot.
- `botConversationController.js`: entrada de eventos del bot y reset de sesión.
- `whatsappConnectController.js`: QR/status/envío de prueba para WhatsApp Connect.
- `whatsappConnectWebhookController.js`: resolución de integración e ingesta de webhook.
- `pushController.js`: registro/baja de dispositivos push y notificaciones.

## Variables de entorno

### Backend (`backend/.env`)

Usa como base `backend/.env.example`:

- `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`
- `JWT_SECRET`, `JWT_EXPIRES_IN`
- `PORT`, `API_PREFIX`, `CORS_ORIGIN`
- `WC_API_URL` (URL base del API WhatsApp Connect)
- `WC_SERVICE_JWT` (token de servicio permanente emitido por `whatsapp-connect-v2`)
- `WC_TIMEOUT_MS` (opcional, default `8000`)
- `WC_WEBHOOK_MAX_SKEW_MS` (opcional, ventana anti-replay del webhook)
- `WC_WEBHOOK_ENABLED` (opcional, `true`/`false`; deshabilita ingesta de webhooks)
- `WC_WEBHOOK_DEBUG` (opcional, `true`/`false`; logs extra `[wc-webhook:debug]` con pasos y payloads resumidos)
- `META_APP_ID`, `META_EMBEDDED_SIGNUP_CONFIG_ID` (Embedded Signup de WhatsApp Cloud API; ver `docs/meta-cloud-api-requisitos.md`)
- Otras variables Meta (`META_APP_SECRET`, `META_WEBHOOK_VERIFY_TOKEN`, tokens Graph, etc.) en `backend/.env.example`

### Frontend (`frontend/.env`)

Usa `frontend/.env.example`:

- `VITE_API_BASE_URL=http://localhost:4000/api`

### Bot (`bot/.env`)

Usa `bot/.env.example`:

- DB y OpenAI como antes
- `BACKEND_API_URL=http://localhost:4000/api`
- `BACKEND_SERVICE_TOKEN=<secreto_compartido_backend_y_bot>` (mismo valor en `backend/.env`)
- Con multi-tenant, el owner va en cada request (`owner_user_id` en body o `ownerUserId` en query); ver contrato en el plan de auth global.

## Puesta en marcha

1. Backend
   - `cd backend`
   - `npm install`
   - `npm start`

2. Frontend
   - `cd frontend`
   - `npm install`
   - `npm run dev`

3. Bot
   - Configurar entorno Python e instalar `requirements.txt`
   - Ejecutar FastAPI del bot: `python -m src.server`

4. Mobile (Ionic + Capacitor wrapper)
   - `cd mobile`
   - `npm install`
   - `npm run sync` (hace build de `frontend`, copia a `mobile/www` y ejecuta `cap sync`)
   - Requisito Android: usar Gradle JDK 21+ (si falla con `invalid source release: 21`, cambia `JAVA_HOME` o el Gradle JDK de Android Studio)
   - Android: `npm run android`
   - iOS: `npm run ios`

5. Chat web
   - `cd bot/chat`
   - `python -m http.server 8090`
   - Selector de vendedor (multi-tenant): elige catálogo A o B en la barra lateral; cada mensaje envía `owner_user_id` al bot. Los UUID están en `bot/chat/app.js` (`CHAT_OWNERS`); sustituye el de B por un usuario real con catálogo en tu backend. Mismo teléfono de prueba sirve para comparar dos tenants (hilos CRM distintos).

## Flujo web -> app mobile

- La UI sigue viviendo en `frontend/` (React + Vite).
- `mobile/` no reimplementa pantallas; solo embebe el resultado de `frontend/dist` en WebView nativa.
- El script `mobile/scripts/sync-web.mjs` limpia y sincroniza `frontend/dist` hacia `mobile/www`.
- Capacitor carga `mobile/www` mediante `mobile/capacitor.config.ts` (`webDir: "www"`).

## Flujo de autenticacion

1. Registro/login de usuario:
   - `POST /api/auth/register`
   - `POST /api/auth/login`

2. Token de servicio (bot, multi-tenant):
   - Definir `BACKEND_SERVICE_TOKEN` en **backend** y **bot** (secret fuerte, no exponer al frontend)
   - En cada llamada M2M enviar `owner_user_id` (JSON) o `ownerUserId` (query) según el endpoint
   - Tokens legacy por tenant (`POST /api/auth/service-tokens`) siguen funcionando para integraciones 1:1

## Endpoints principales

- Auth: `/api/auth/*`
- Dashboard: `GET /api/dashboard/kpis`
- Clientes: `/api/clients`
- Conversaciones: `/api/conversations`, `/api/conversations/:id/messages`
- Vehiculos: `/api/vehicles`
- FAQs: `/api/faqs`
- Promociones: `/api/promotions`
- Bot integration: `POST /api/bot/conversation-events`
- WhatsApp Cloud API (Meta): Embedded Signup, webhooks y envío de prueba vía rutas Meta (ver `docs/meta-cloud-api-requisitos.md`)

## Flujo WhatsApp Connect (proxy backend)

> **Deprecado.** WhatsApp Connect está desmontado en el backend (`apiRoutes.js`). Usar WhatsApp Cloud API: [`docs/meta-cloud-api-requisitos.md`](docs/meta-cloud-api-requisitos.md). La documentación siguiente se conserva como referencia histórica; no seguir el flujo de QR.

1. El usuario crea una integracion de canal `whatsapp` con proveedor `whatsapp-connect` en `Perfil`.
2. El frontend llama `POST /api/internal/whatsapp/qr-link`.
3. El backend usa `WC_SERVICE_JWT` global desde entorno y ejecuta:
   - `POST /devices/:id/connect`
   - `POST /devices/:id/public-link`
   - `GET /devices/:id/status`
   - `POST /devices/:id/messages/send`
4. El backend responde `{ url, expiresAt }` y el frontend abre el QR en una nueva pestana.

Notas de seguridad:
- El JWT de WhatsApp Connect y las credenciales de servicio nunca se exponen al frontend.
- El backend no hace re-login legacy; para `401/403` registra `service_jwt_invalid_or_missing_scope` y falla la petición.

## Service JWT en WhatsApp Connect v2

### Scopes requeridos

- `devices:status:read`
- `devices:public-link:write`
- `messages:send`
- `messages:test`

### Generar token permanente

1. Obtener JWT de superadmin:
   - `POST /auth/login`
2. Crear Service JWT:
   - `POST /auth/service-jwt`
   - body sugerido:
     - `service: "car-advisor-bot"`
     - `scopes: ["devices:status:read","devices:public-link:write","messages:send","messages:test"]`
3. Guardar el `token` retornado en `backend/.env` como `WC_SERVICE_JWT`.

### Rotación y revocación

1. Listar tokens emitidos:
   - `GET /auth/service-jwt`
2. Rotar:
   - crear un token nuevo con `POST /auth/service-jwt`
   - actualizar `WC_SERVICE_JWT` en entorno y redeploy
   - validar operaciones (`status`, `public-link`, `messages/send`)
3. Revocar token anterior:
   - `POST /auth/service-jwt/:id/revoke`

## Notas de migracion

- Se agrego `backend/src/migrations` y `backend/src/seeders`.
- El backend usa Sequelize con `sequelize.sync()` al iniciar para alinear tablas en entornos de desarrollo.
- El bot conserva fallback a MySQL local aunque ahora puede reportar eventos al backend Node.

### Plantilla de reapertura (WhatsApp Cloud API)

Las conexiones nuevas la crean al terminar Embedded Signup. Para los WABA que ya estaban activos, ejecútalo una vez después de migrar. El script llama a `ensureReopenDefaultTemplate` (no inserta el nombre a ciegas). Una segunda ejecución reutiliza la plantilla `cab_re_` y no crea otra.

```bash
cd backend && npm run db:migrate && node src/scripts/ensureReopenTemplates.js
```

## Despliegue backend en Easy Panel (Docker Compose)

Este repositorio incluye un `docker-compose.yml` para levantar solo el backend:

- Servicio: `backend`
- Build: `./backend/Dockerfile`
- Base de datos: MySQL externo (no incluido en el compose)

### Variables minimas requeridas en Easy Panel

- `DB_HOST`
- `DB_PORT` (normalmente `3306`)
- `DB_NAME`
- `DB_USER`
- `DB_PASSWORD`
- `JWT_SECRET`
- `CORS_ORIGIN` (ej: `https://tu-frontend.com`)

Tambien puedes definir (opcionales): `PORT`, `API_PREFIX`, `JWT_EXPIRES_IN`, `BOT_ENGINE_URL`, `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`.

### Pasos en Easy Panel

1. Crear una app usando este repositorio.
2. Seleccionar `docker-compose.yml` en la raiz del proyecto.
3. Cargar las variables de entorno requeridas.
4. Exponer/publicar el puerto del servicio (`PORT`, por defecto `4000`).
5. Desplegar.

### Prueba rapida

- Healthcheck manual: `GET /health`.
