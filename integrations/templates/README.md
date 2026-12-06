# Seguimiento de plantillas

Registra los intentos de WhatsApp de boleta mensual y requerimiento de llamada asociados a un caso. No envia mensajes, no programa boletas y no prueba que se haya realizado una llamada. Una plantilla aprobada por Meta tampoco prueba que se haya enviado.

## Activacion

1. Un operador aplica `schema.sql` con `psql -v ON_ERROR_STOP=1 -f ...` sobre la misma base que `db/schema.sql`. La migracion es idempotente. El rol del servidor necesita lectura de `cases` y de ambas tablas de esta integracion, `INSERT, UPDATE` en `template_attempts` e `INSERT` en `template_zernio_events`. No exponer estas tablas directamente a usuarios del portal.
2. Configurar `TEMPLATES_ZERNIO_ACCOUNT_ID` (cuenta conectada de WhatsApp en Zernio), `TEMPLATES_ZERNIO_WEBHOOK_SECRET` (secreto aleatorio dedicado, de al menos 32 caracteres) y, si se monta el alta HTTP, `TEMPLATES_INGEST_TOKEN` (otro secreto aleatorio, de al menos 32 caracteres). No compartirlos con el navegador ni usar la API key del proveedor. Activar con `ALCUBICO_TEMPLATES_ENABLED=1`; el valor por defecto mantiene las escrituras deshabilitadas.
3. Montar las rutas con la fabrica de abajo. En Zernio, configurar una URL HTTPS dedicada y suscribir solo `message.sent`, `message.held`, `message.delivered`, `message.read` y `message.failed` del perfil correspondiente. No usar la URL de mensajes entrantes. La prueba `webhook.test` confirma que responde, no modifica un caso.
4. Conectar el productor de intentos descrito abajo. Sin ese productor, un webhook no vincula un mensaje a un caso y no aparecen intentos. No se hace backfill desde conversaciones, telefonos ni fechas aproximadas.

Usar `makeTemplateRoutes({env, query, readBody, send})` de `routes.cjs`: `query(sql)` es una promesa con el stdout de `queryStdin` (`psql -AtX`), `readBody(req)` envuelve el lector JSON de `server.cts` y `send` es `sendJson`. La funcion resultante `await route(req, res, pathname, principal?)` devuelve `true` si manejo la ruta y `false` si no le corresponde.

- `POST /api/templates/zernio/webhook`: antes de la autenticacion de sesion y de cualquier lector de cuerpo. Necesita el `IncomingMessage` crudo, sin `setEncoding`, sin reserializar ni editar el JSON. Firma HMAC-SHA256 en hexadecimal sobre bytes crudos (`X-Zernio-Signature`). Se cotejan `X-Zernio-Event` y `X-Zernio-Event-Id` cuando llegan. Un evento nuevo o repetido responde `200 {duplicate}`; los no soportados y las muestras firmadas responden `200 {ignored:true}`. Cuenta equivocada: `403`. Error de persistencia: `503` para que Zernio reintente. Vigilar la latencia de escritura (Zernio espera un `2xx` en cinco segundos) y los eventos en su cola de fallos.
- `POST /api/templates/attempts`: antes de la autenticacion de sesion, pero con `Authorization: Bearer` exclusivo del productor interno. Opcional si el productor llama al store directamente. No exponer este endpoint a clientes ni permitir que un navegador suministre su token.
- `GET /api/cases/:caseId/template-deliveries`: despues de `authenticate`. Solo `admin`, sin tomar la cuenta del query string. A una cuenta equivocada el store por cuenta no le revela si existe el caso. Un caso inexistente responde `404` con la integracion activa. Desactivada devuelve `200 {enabled:false,deliveries:[]}` y un caso sin intentos con la integracion activa devuelve `200 {enabled:true,deliveries:[]}`.

## Fuente de intentos

El productor de boletas o requerimientos debe obtener `caseId` y `accountId` de su vinculo de negocio verificado, no del payload de Zernio. Por intento real usa un UUID propio estable para reintentar **el registro**, y declara el resultado comprobable. El body del alta HTTP y el argumento de `makeTemplateStore({query,zernioAccountId}).recordAttempt(...)` son iguales:

| Campo | Contrato |
| --- | --- |
| `attemptId` | UUID opaco y estable del intento; reenviar los mismos datos al reintentar el registro. |
| `caseId`, `accountId` | Identificadores internos del caso y su cuenta. Ambos deben coincidir en Postgres. |
| `zernioAccountId` | Cuenta conectada que uso el productor; debe coincidir con la configurada. |
| `kind` | `boleta_mensual` o `requerimiento_llamada`. |
| `reference` | Opcional: numero de boleta o folio de requerimiento que ya exista en el sistema de origen. Acepta 1 a 8 digitos, `BOL-` seguido de 1 a 12 digitos para boleta o `REQ-` seguido de 1 a 12 digitos para requerimiento. Sin folio, omitir o enviar `null`. La sintaxis no prueba el origen: nunca enviar RUT, telefono, nombre, enlaces, importes, ni datos del destinatario. |
| `attemptedAt` | Fecha ISO 8601 con zona horaria del intento; no cambiarla en reintentos de registro. |
| `outcome` | `unknown` si no hay resultado confirmado (p. ej. timeout o respuesta perdida), `rejected` solo ante rechazo definitivo y `accepted` si Zernio confirma el intento con identificador de WhatsApp. |
| `platformMessageId` | Solo para `accepted`: `data.messageId` (`wamid.…`) de la respuesta exitosa del envio WhatsApp. No usar el `message.id` interno de Zernio. |

El alta responde `{attemptId,outcome}`. Un registro `unknown` se puede completar con el mismo intento y datos inmutables. La repeticion exacta no agrega un intento ni cambia su fecha; reutilizar un UUID con otros datos o un `wamid` con otro UUID responde `409`. Si se pierde la respuesta del transporte, reconciliar contra el origen antes de volver a enviar: este modulo nunca reintenta el envio.

## Lectura y estados

El store `listByCase({caseId,accountId})` exige una cuenta valida o `accountId:null` explicitamente para un administrador autorizado. Devuelve `null` si no hay caso en el ambito, o `{attempts:[{attemptId,kind,status,attemptedAt,statusAt,reference}]}`. El HTTP mapea a `{enabled:true,deliveries:[{id,kind,status,occurredAt,attemptedAt,reference}]}` con `kind` igual a `bill` o `request` y `occurredAt` igual a `statusAt`. Devuelve un maximo de 60 intentos, ordenados por `attemptedAt` descendente.

- `unknown`, `accepted`, `rejected` provienen del productor. `accepted` no significa enviado ni entregado.
- `held`: Meta lo retuvo; `sent`: el proveedor confirma el envio, no la entrega. `failed`: el proveedor confirma que fallo la entrega. `delivered` y `read`: hay evidencia de entrega o lectura, respectivamente.
- La proyeccion prioriza la evidencia `read > delivered > failed > sent > held` para que los reintentos o el desorden de recepcion no degraden una confirmacion. Para el mismo estado se conserva la primera fecha de evidencia. `sent` usa `message.sentAt`; los demas eventos usan `statusAt`. Sin webhook, la fecha corresponde al registro del resultado del productor (no a la entrega).
- Los webhooks no crean intentos ni reasignan mensajes: solo agregan evidencia cruzada por cuenta Zernio y hash de `message.platformMessageId`. Se deduplican de forma atomica por cuenta y hash del `id` del evento. Los eventos validos que llegan antes del registro quedan disponibles para correlacion posterior. No se guardan cuerpos, textos, adjuntos, errores detallados, destinatarios ni identificadores de mensajes/eventos en claro. No hay purga automatica; definir retencion de eventos no vinculados antes de habilitar volumen real.

Fuentes: [OpenAPI oficial de Zernio](https://zernio.com/openapi.json) (`WebhookPayloadMessageSent`, `WebhookPayloadMessageDeliveryStatus`, `InboxWebhookAccount` y endpoints de inbox), [reglas de webhook y firma](https://docs.zernio.com/webhooks.md). Se contrastaron `data.messageId`, `account.accountId`/`account.id` y `message.platformMessageId` con el adaptador y fixtures de IAxTi. `whatsapp.template.status_updated` es revision de una plantilla, no entrega; `message.played` refiere a audio, no a estas plantillas.

Pruebas sin envios: `node --test test/templates-tracking.test.js`. Con `TEMPLATES_TEST_POSTGRES=1` tambien prueba la persistencia en un contenedor efimero local `postgres:16-alpine`, sin red ni datos reales.
