# Cola Redis para WhatsApp

`cola-redis.cjs` solo guarda eventos normalizados y administra lotes. No verifica webhooks, descarga medios, llama al modelo ni envia mensajes; el puente y el worker conservan esas responsabilidades.

## Interfaz

```js
const { crearCola } = require('./cola-redis.cjs');
const cola = await crearCola({ socketPath: '/run/waterx-redis/redis.sock', namespace: 'waterx:whatsapp' });
```

- `enqueue({ accountId, conversationId, messageKey, eventKey, sentAt, text, attachments, platformMessageId? })` confirma con `{ accepted: true, duplicate: false }` si guardo el evento y con `{ accepted: true, duplicate: true }` si ya existe su clave de mensaje o evento en la misma cuenta y chat. El orden debe ser **validar el webhook, esperar `enqueue`, recien entonces responder HTTP 2xx**. Si Redis no confirma o esta lleno, responder con error reintentable, no con un ACK HTTP. Un timeout puede ocurrir despues de que Redis guardo el evento: repetir con las mismas claves es seguro dentro de la retencion.
- `claimReady()` devuelve `null` si no hay lote para reclamar en ese sondeo o `{ id, token, attempt, leaseUntil, events }`. `id` identifica el mismo lote en todos sus intentos, `token` identifica solo ese reclamo, `attempt` empieza en 1 y `leaseUntil` es epoch en milisegundos segun Redis. Llamadas concurrentes pueden reclamar chats distintos, nunca dos leases vigentes para el mismo chat.
- `renew(batch)` comprueba `{ id, token }` y extiende el lease; devuelve el nuevo `leaseUntil` o `null` si se perdio. Renovar durante trabajo largo y justo antes de un efecto externo; si falla la renovacion, abortar y no iniciar el efecto.
- `ack(batch)` cierra un lote entregado; `fail(batch)` lo descarta de manera terminal; `retry(batch, { delayMs } = {})` lo vuelve a poner disponible tras una espera (1 s por defecto, rango de 0 a 3.600.000 ms), sin dejar que otro lote del chat se adelante. Los tres devuelven `false` con un lease vencido o reemplazado. Si ya se consumio el maximo de intentos, `retry` es terminal y devuelve `true` si cerro el lote. Un lease vencido en el ultimo intento se descarta en un sondeo posterior. No hay bandeja de fallos; el worker debe registrar resultados por codigos, sin contenido ni identificadores privados.
- `close()` deja finalizar comandos en curso e impide nuevos comandos. No libera leases: otro worker recupera los lotes tras su vencimiento.

`sentAt` acepta ISO 8601 con zona o epoch en milisegundos. Las partes se entregan por `sentAt`, con desempate por orden atomico de ingreso a Redis. `text` puede ser cadena o `null`; si no se aporta, usa `''`. `attachments` es un array de JSON normalizado (maximo 32 elementos, por defecto `[]`); guardar referencias, no medios binarios ni credenciales. `platformMessageId` es una cadena opcional. Los demas campos se descartan.

## Ventanas, recuperacion y limites

Un lote abre al llegar su primera parte. Puede recibir mas hasta el menor de **4 s despues de la ultima parte** y **15 s desde la primera**. Los duplicados no mueven el reloj. Si vence la ventana, se alcanza el limite de partes/bytes o el lote ya fue reclamado, llega un lote nuevo para el mismo chat. La ventana marca cuando madura el lote; si hay un lote anterior pendiente del mismo chat, se respeta el orden. El reloj es `TIME` de Redis, no el del webhook ni el de cada worker.

Las transiciones son atomicas. El token anterior no puede renovar, cerrar ni reprogramar un lote tras perder el lease. Esto protege la cola, **no garantiza un solo efecto externo**: si un worker se pausa o pierde el lease durante una peticion, Redis no puede revocar esa peticion. Usa el `id` estable como clave de idempotencia del proveedor, y si no puedes confirmar una operacion ni garantizar su idempotencia, no la reintentes automaticamente.

Los pendientes y sus deduplicadores no caducan mientras haya trabajo sin resolver. Al cerrar un lote se borran sus partes y quedan solo hashes de deduplicacion por el periodo configurado. Si se excede la capacidad o los comandos simultaneos, la cola lanza `WHATSAPP_QUEUE_FULL` sin guardar un evento nuevo. Errores de conexion, CLI o timeout lanzan `WHATSAPP_QUEUE_UNAVAILABLE`. Las opciones se validan sin incluir valores privados en los errores.

| Opcion numerica | Predeterminado | Rango |
| --- | ---: | --- |
| `debounceMs` | 4.000 | 1 a 60.000 |
| `maxWaitMs` | 15.000 | `debounceMs` a 120.000 |
| `leaseMs` | 300.000 | 100 a 900.000 |
| `maxAttempts` | 4 | 1 a 20 |
| `dedupTtlMs` | 7 dias | 100 ms a 30 dias |
| `maxEventBytes` | 16.384 | 1 a 131.072 |
| `maxBatchBytes` | 131.072 | `maxEventBytes` a 524.288 |
| `maxBatchEvents` | 32 | 1 a 128 |
| `maxChatBatches` | 8 | 1 a 64 |
| `maxQueuedBatches` | 200 | 1 a 1.000 |
| `maxDedupKeys` | 100.000 | 2 a 1.000.000 (dos hashes por evento) |
| `commandTimeoutMs` | 5.000 | 100 a 60.000 |
| `maxCommands` | 16 | 1 a 128 por instancia de la fabrica |

## Instancia y pruebas

- Requiere Redis 7 standalone y `redis-cli` 7 con `--json`, `-e` y `-x`, sin dependencia npm. `cliPath` permite indicar un binario absoluto confiable. Cada operacion ejecuta un CLI con tiempo y salida acotados. Los eventos y tokens viajan por stdin; si se configura autenticacion por URL, la clave solo se pasa como `REDISCLI_AUTH` al subproceso, no como argumento ni registro.
- Prefiere `socketPath` absoluto (permisos privados). Alternativamente usa `url: 'redis://127.0.0.1:6379/0'`, `localhost` (resuelto a `127.0.0.1`) o `[::1]`. Se excluyen otros destinos y `rediss://`: el CLI no verifica el nombre del servidor TLS. Si Redis no es local, usa un tunel gestionado que verifique el destino y exponga solo loopback o un socket privado. Inyecta la URL autenticada con el gestor de secretos, no en el codigo ni en la linea de comandos.
- Usar Redis dedicado o un usuario ACL restringido al prefijo y a los comandos necesarios. `namespace` separa instancias logicas y ambientes, no sustituye ACL. Usa el mismo `namespace`, base Redis y opciones en todos los procesos de una cola; usa namespaces distintos para pruebas y otros ambientes. Las claves se guardan bajo `<namespace>:v1:`. No Redis Cluster ni politica de eviccion; usa `noeviction`, almacenamiento persistente y AOF. `appendfsync always` es necesario si un ACK debe sobrevivir una caida del host sin la ventana de perdida de `everysec`. Controla capacidad y disponibilidad de disco/Redis: responder a un webhook no es una confirmacion de replicas ni un backup.
- Las pruebas levantan Redis aislado mediante socket Unix sin TCP. Si no hay binarios locales, se usa la imagen **ya precargada** `redis:7-alpine` y el socket Docker local, con `--network none` y sin puertos publicados. No leen variables de conexion ni contactan Redis existentes. Sin binarios ni imagen se omiten las pruebas de integracion, salvo con `WHATSAPP_REDIS_TEST_REQUIRED=1`.

```sh
WHATSAPP_REDIS_TEST_REQUIRED=1 node --test test/whatsapp-redis.test.js
```
