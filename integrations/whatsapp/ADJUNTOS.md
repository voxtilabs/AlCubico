# Adjuntos de WhatsApp en el piloto (Zernio)

`integrations/whatsapp/adjuntos.cjs` extrae texto util de los adjuntos de un mensaje
entrante de WhatsApp y lo devuelve acotado para entregarselo al agente. No toca el
puente, la cola ni el transporte; es un modulo independiente que la cola puede llamar
por mensaje. Todo el procesamiento es local: ningun archivo sale de la maquina.

## Interfaz para la cola

```js
const { prepararAdjuntos } = require('../integrations/whatsapp/adjuntos.cjs');

// attachments: message.attachments tal como llegan en el webhook message.received
// (array de { type, url, payload }). config: el mismo objeto de cargarConfig del
// puente alcanza; este modulo usa accountId y zernioKey.
const texto = await prepararAdjuntos(attachments, config);
```

Union concreta con la cola existente: `lotes.cjs` recibe una opcion `preparar` y la
llama por evento como `preparar(attachments, { ...config, platformMessageId,
conversationId })`; el puente ya inyecta este modulo ahi
(`preparar: prepararAdjuntos`). Los campos extra que agrega la cola se ignoran sin
problema: solo se leen `accountId` y `zernioKey` (mas los opcionales de abajo). Si el
evento no trae `attachments`, devuelve `''` en lugar de fallar.

- Devuelve `''` si no hay adjuntos. Con adjuntos devuelve una linea por archivo
  (`[Adjunto N: etiqueta] ...`), listas para anexar al turno del agente, por ejemplo
  `${textoDelMensaje}\n${textoDeAdjuntos}`.
- Nunca falla por un archivo: cada fallo se explica en su linea (descarga, formato,
  OCR faltante, tiempo excedido). No inventa contenido: lo que no se extrajo se dice.
- Solo lanza excepcion por entrada/configuracion invalida (attachments que no es
  array, o config sin `accountId`/`zernioKey` validos). La cola debe capturarla como
  fallo del mensaje, no del archivo.
- Opcionales en config: `fetchImpl` (inyectado por pruebas), `tmpDir` (base absoluta
  del temporal), `limites` y `binarios` (ver mas abajo). Todo lo demas del objeto de
  `cargarConfig` se ignora sin problema.

Ejemplo de salida:

```
[Adjunto 1: nota de voz (ogg)] Transcripcion en espanol (nota de voz): la lectura del medidor es doce.
[Adjunto 2: pdf] Texto del PDF: LECTURA DEL MEDIDOR: 12345
[Adjunto 3: imagen (png)] No se pudo extraer texto: no hay OCR local disponible (tesseract no instalado).
[Adjunto 4: video (mp4)] Formato no soportado para extraccion local en este canal.
[Se omitieron 2 adjuntos adicionales: maximo 4 por mensaje.]
```

## Descarga (contrato Zernio, revisado en el OpenAPI oficial)

- `InboxWebhookMessage.attachments[].url` de WhatsApp entrante apunta al endpoint
  autenticado `GET /v1/whatsapp/media/{mediaId}`, que exige `accountId` (query) y
  `Authorization: Bearer <API key>`.
- La URL entrante solo se acepta si es exactamente ese endpoint en
  `https://zernio.com` (HTTPS, host exacto, sin puerto ni credenciales). La peticion
  se reconstruye desde cero con el `accountId` propio: el token nunca viaja a otro
  host y no se descargan enlaces arbitrarios (CDN de otras plataformas, `share`, etc.
  se descartan sin descargar).
- `fetch` con `redirect: 'error'`: toda redireccion se bloquea.
- La respuesta se lee por stream con tope de bytes; HTTP de error, tamano o tiempo
  excedido se reportan por archivo.

## Formatos y que hace cada uno

| Familia | Deteccion | Extraccion |
| --- | --- | --- |
| Audio (ogg/opus de nota de voz, wav, mp3, flac, m4a) | bytes magicos | ffmpeg a WAV 16k mono (recorte a `audioMaxSeg`) y `whisper-cli` con `ggml-small.bin`, idioma espanol |
| PDF con capa de texto | `%PDF` | `pdftotext` (hasta `pdfMaxPaginas`) |
| PDF escaneado (sin texto) | `pdftotext` vacio | `pdftoppm` renderiza y OCR con tesseract si esta; si no, se informa claramente |
| Imagen (png, jpeg, webp) | bytes magicos | OCR con tesseract si esta (webp se convierte con ffmpeg); si no, se informa claramente |
| TXT/CSV | decodifica como UTF-8 estricto sin controles | parser nativo en Node, acotado |
| Video y cualquier otro binario | bytes magicos | no soportado: se informa claramente, no se intenta |

El tipo declarado del webhook nunca se confia para elegir el extractor: manda la
deteccion por bytes magicos (el tipo solo desambigua audio/video en contenedores mp4).

## Requisitos del entorno

| Binario | Ruta por defecto | Nota |
| --- | --- | --- |
| ffmpeg / ffprobe | `/usr/bin/ffmpeg`, `/usr/bin/ffprobe` | conversion y duracion de audio; webp a png |
| whisper-cli | `/usr/bin/whisper-cli` | transcripcion; `-l es`, hilos acotados |
| modelo | `/root/.cache/whisper-models/ggml-small.bin` | whisper small multilingue |
| pdftotext | `/usr/bin/pdftotext` | texto de PDF |
| pdftoppm | `/usr/bin/pdftoppm` | render de PDF escaneado a PNG (150 dpi) |
| tesseract | `/usr/bin/tesseract` | OCR; **en esta maquina no esta instalado**, por lo que imagenes y PDFs escaneados hoy se reportan como "OCR local no disponible" |
| nice | `/usr/bin/nice` | baja prioridad CPU de los parsers; si falta, corren normal |

Si falta un binario, el mensaje por archivo lo dice; el resto de adjuntos del mismo
mensaje sigue procesandose. Instalar `tesseract-ocr` (con `tesseract-ocr-spa`)
activaria OCR sin cambios de codigo.

## Limites y aislamiento

Por llamada se crea un directorio temporal privado unico con `mkdtemp` (`wx-adj-`,
permisos 0700, nombres genericos: sin nombres de usuario ni del archivo original) que
siempre se borra al terminar, incluso con fallo. Los procesos externos corren con argv
sin shell, entorno minimo, `nice -n 10`, kill del grupo de proceso al timeout y
salidas acotadas en memoria.

| Limite | Defecto | Techo configurable |
| --- | --- | --- |
| `maxAdjuntos` | 4 (el resto se omite avisando) | 16 |
| `descargaMaxBytes` | 16 MB | 64 MB |
| `descargaTimeoutMs` | 20 s | 120 s |
| `audioMaxSeg` | 30 s (se informa el recorte) | 600 s |
| `whisperHilos` | 4 | 16 |
| `pdfMaxPaginas` | 10 | 50 |
| `ocrMaxPaginas` | 3 | 10 |
| `textoMaxBytes` | 512 KB | 2 MB |
| `salidaPorAdjuntoChars` | 1500 | 8000 |
| `salidaTotalChars` | 3000 | 16000 |
| `ffmpegTimeoutMs` / `whisperTimeoutMs` / `pdfTimeoutMs` / `renderTimeoutMs` / `ocrTimeoutMs` | 30 s / 300 s / 20 s / 60 s / 90 s | 300 s / 600 s / 120 s / 300 s / 300 s |

Los valores se sobreescriben con `config.limites` (solo claves conocidas y por debajo
del techo; el resto lanza error). `config.binarios` permite cambiar rutas solo por
rutas absolutas (las pruebas lo usan para inyectar dobles).

## Rendimiento observado (esta maquina)

whisper-cli con ggml-small y 4 hilos transcribio 3,4 s de audio en ~23 s de reloj
(~7x tiempo real, CPU cargada). Con el tope por defecto de 30 s de audio, el peor caso
de una nota de voz ronda los 3,5 minutos dentro de `whisperTimeoutMs` de 300 s. La
cola debe llamar a `prepararAdjuntos` en segundo plano (el webhook ya respondio antes)
y considerar subir `audioMaxSeg`/`whisperTimeoutMs` solo si acepta esperas mayores.

## Pruebas

`node --test test/whatsapp-adjuntos.test.js`. Acreditacion de pruebas vs dobles:

- Reales (extraccion de verdad, archivos sinteticos): TXT/CSV nativo, PDF con texto
  via pdftotext, PDF escaneado hasta render con pdftoppm, y audio de punta a punta
  (espeak-ng sintetiza voz en espanol, ffmpeg convierte, whisper-cli transcribe).
- Dobles (marcados en cada prueba): `fetchImpl` falso que nunca toca la red ni
  WhatsApp real, y scripts falsos de whisper-cli/tesseract para cableado, limites de
  tiempo y binarios faltantes.

Ninguna prueba usa credenciales reales, WhatsApp real ni archivos de personas; la
unicas URL solicitadas son el endpoint de Zernio con clave falsa.
