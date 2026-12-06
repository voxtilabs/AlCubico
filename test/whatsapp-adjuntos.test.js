'use strict';

// Pruebas de integrations/whatsapp/adjuntos.cjs (prepararAdjuntos).
//
// Acreditacion de pruebas vs dobles:
// - REALES (extraccion de verdad con binarios locales sobre archivos sinteticos):
//   * TXT/CSV: parseo nativo en Node, sin dobles.
//   * PDF con texto: pdftotext real del sistema sobre un PDF sintetico armado en memoria.
//   * PDF escaneado: pdftotext real (sin capa de texto) y pdftoppm real al renderizar.
//   * Audio: espeak-ng sintetiza voz en espanol, ffmpeg real convierte a WAV 16k y
//     whisper-cli real con el modelo local transcribe (se omite si falta algun binario).
//   * Conversion de audio: ffmpeg real tambien en las pruebas con dobles de whisper.
// - DOBLES (marcadas en cada caso):
//   * fetchImpl falso que solo sirve buffers sinteticos: nunca toca la red ni WhatsApp.
//   * Scripts falsos de whisper-cli y tesseract (cableado, limites de tiempo y rutas).
// Las credenciales son falsas; ningun archivo sale de la maquina ni hay datos de personas.

const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { accessSync, chmodSync, constants: fsConstants, mkdtempSync, readdirSync, rmSync, writeFileSync } = require('node:fs');
const { readFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');
const {
  prepararAdjuntos, detectarFormato, clasificar, urlMediaCanonica, BINARIOS
} = require('../integrations/whatsapp/adjuntos.cjs');

const URL_MEDIA = (id) => `https://zernio.com/api/v1/whatsapp/media/${id}`;
const esEjecutable = (ruta) => { try { accessSync(ruta, fsConstants.X_OK); return true; } catch { return false; } };
const esLegible = (ruta) => { try { accessSync(ruta, fsConstants.R_OK); return true; } catch { return false; } };
const HAY_PDFTOTEXT = esEjecutable(BINARIOS.pdftotext) && esEjecutable(BINARIOS.pdftoppm);
const HAY_FFMPEG = esEjecutable(BINARIOS.ffmpeg) && esEjecutable(BINARIOS.ffprobe);
const HAY_AUDIO_REAL = HAY_FFMPEG && esEjecutable(BINARIOS.whisper) && esLegible(BINARIOS.modeloWhisper) &&
  esEjecutable('/usr/bin/espeak-ng');

function baseTemporal(t, prefijo = 'wx-adj-test-') {
  const dir = mkdtempSync(join(tmpdir(), prefijo));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// fetch doble: mapa mediaId -> Response | funcion(url, init). Registra cada llamada.
function fetchDoble(respuestas, registro = []) {
  return async (url, init) => {
    registro.push({ url: new URL(url), init });
    const id = new URL(url).pathname.split('/').pop();
    const respuesta = respuestas[id] ?? respuestas['*'];
    if (typeof respuesta === 'function') return respuesta(url, init);
    return respuesta ?? new Response(null, { status: 404 });
  };
}

const configBase = (extras = {}) => ({
  accountId: 'acct_demo',
  zernioKey: 'fake-zernio-key',
  ...extras
});

// --- Archivos sinteticos ---

function construirPdf(objetos) {
  let salida = '%PDF-1.4\n';
  const offsets = [0];
  for (let i = 0; i < objetos.length; i++) {
    offsets.push(Buffer.byteLength(salida));
    salida += `${i + 1} 0 obj\n${objetos[i]}\nendobj\n`;
  }
  const inicioXref = Buffer.byteLength(salida);
  let xref = `xref\n0 ${objetos.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objetos.length; i++) xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  salida += `${xref}trailer << /Size ${objetos.length + 1} /Root 1 0 R >>\nstartxref\n${inicioXref}\n%%EOF\n`;
  return Buffer.from(salida, 'latin1');
}

function pdfConTexto() {
  const contenido = 'BT /F1 12 Tf 72 720 Td (LECTURA DEL MEDIDOR: 12345) Tj ET';
  return construirPdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${Buffer.byteLength(contenido)} >>\nstream\n${contenido}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ]);
}

function pdfEscaneado() {
  // Pagina unicamente de imagen (1 pixel gris estirado a toda la hoja): sin capa de texto.
  const imagen = '<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length 1 >>\nstream\n\x00\nendstream';
  const contenido = 'q 612 0 0 792 0 0 cm /Im0 Do Q';
  return construirPdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>',
    imagen,
    `<< /Length ${Buffer.byteLength(contenido)} >>\nstream\n${contenido}\nendstream`
  ]);
}

function wavSilencio(segundos = 0.5) {
  const muestras = Math.floor(8000 * segundos);
  const datos = Buffer.alloc(muestras * 2);
  const cab = Buffer.alloc(44);
  cab.write('RIFF', 0);
  cab.writeUInt32LE(36 + datos.length, 4);
  cab.write('WAVE', 8);
  cab.write('fmt ', 12);
  cab.writeUInt32LE(16, 16);
  cab.writeUInt16LE(1, 20);
  cab.writeUInt16LE(1, 22);
  cab.writeUInt32LE(8000, 24);
  cab.writeUInt32LE(16000, 28);
  cab.writeUInt16LE(2, 32);
  cab.writeUInt16LE(16, 34);
  cab.write('data', 36);
  cab.writeUInt32LE(datos.length, 40);
  return Buffer.concat([cab, datos]);
}

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64)]);
const MP4 = Buffer.concat([Buffer.alloc(4), Buffer.from('ftypisom'), Buffer.alloc(64)]);

function scriptDoble(t, nombre, contenido) {
  const dir = baseTemporal(t, 'wx-adj-dobles-');
  const ruta = join(dir, nombre);
  writeFileSync(ruta, contenido);
  chmodSync(ruta, 0o755);
  return ruta;
}

// El doble de whisper-cli escribe el texto en <valor de -of>.txt, como el real.
const WHISPER_DOBLE = '#!/bin/sh\nprev=""\nfor a in "$@"; do\n  if [ "$prev" = "-of" ]; then printf "TRANSCRIPCION DOBLE\\n" > "$a.txt"; fi\n  prev="$a"\ndone\n';
const WHISPER_LENTO = '#!/bin/sh\nsleep 30\n';
// El doble de tesseract escribe el texto en <segundo argumento>.txt, como el real.
const TESSERACT_DOBLE = '#!/bin/sh\nprintf "OCR DOBLE 42\\n" > "$2.txt"\n';

// --- Pruebas de entrada y configuracion ---

test('valida attachments y configuracion antes de tocar nada', async () => {
  assert.equal(await prepararAdjuntos([], configBase()), '');
  // La cola puede recibir eventos sin el campo attachments: no es un error.
  assert.equal(await prepararAdjuntos(undefined, configBase()), '');
  assert.equal(await prepararAdjuntos(null, configBase()), '');
  await assert.rejects(() => prepararAdjuntos('no-array', configBase()), TypeError);
  // Llamada estilo cola (lotes.cjs): {...config, platformMessageId, conversationId}.
  const registro = [];
  assert.equal(await prepararAdjuntos([{ type: 'file', url: URL_MEDIA('cola-1') }],
    configBase({
      platformMessageId: 'wamid.demo', conversationId: 'opaque:direct-demo',
      fetchImpl: fetchDoble({ 'cola-1': new Response('dato') }, registro)
    })), '[Adjunto 1: texto] Contenido: dato');
  assert.equal(registro.length, 1);
  await assert.rejects(() => prepararAdjuntos([{}], configBase({ accountId: '' })), /accountId/);
  await assert.rejects(() => prepararAdjuntos([{}], configBase({ zernioKey: 'con espacio' })), /zernioKey/);
  await assert.rejects(() => prepararAdjuntos([{}], configBase({ limites: { desconocido: 1 } })), /limites\.desconocido/);
  await assert.rejects(() => prepararAdjuntos([{}], configBase({ limites: { descargaMaxBytes: 10 * 1024 ** 3 } })), /limites\.descargaMaxBytes/);
  await assert.rejects(() => prepararAdjuntos([{}], configBase({ binarios: { whisper: 'relativo' } })), /binarios\.whisper/);
  await assert.rejects(() => prepararAdjuntos([{}], configBase({ tmpDir: 'relativo' })), /tmpDir/);
  await assert.rejects(() => prepararAdjuntos([{}], configBase({ fetchImpl: 'no-funcion' })), /fetchImpl/);
});

test('detecta formatos por bytes magicos aunque el tipo declarado mienta', () => {
  assert.equal(detectarFormato(Buffer.from('%PDF-1.7 resto')), 'pdf');
  assert.equal(detectarFormato(Buffer.from('OggSoooo')), 'ogg');
  assert.equal(detectarFormato(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE')])), 'wav');
  assert.equal(detectarFormato(Buffer.from('fLaCdatos')), 'flac');
  assert.equal(detectarFormato(Buffer.from('ID3datos')), 'mp3');
  assert.equal(detectarFormato(Buffer.from([0xff, 0xfb, 0x90, 0x00])), 'mp3');
  assert.equal(detectarFormato(MP4), 'mp4');
  assert.equal(detectarFormato(PNG), 'png');
  assert.equal(detectarFormato(JPEG), 'jpeg');
  assert.equal(detectarFormato(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP')])), 'webp');
  assert.equal(detectarFormato(Buffer.from('Nombre,Consumo\nABC,12\n')), 'texto');
  assert.equal(detectarFormato(Buffer.from([0x00, 0x01, 0x02, 0x03])), 'desconocido');
  // El tipo declarado solo desambigua mp4: audio frente a video.
  assert.equal(clasificar(MP4, 'audio').familia, 'audio');
  assert.equal(clasificar(MP4, 'video').familia, 'multimedia');
  assert.equal(clasificar(PNG, 'file').familia, 'imagen');
});

test('solo acepta la URL exacta del endpoint autenticado de Zernio', () => {
  const canonica = urlMediaCanonica('https://zernio.com/api/v1/whatsapp/media/abc-123', 'acct_demo');
  assert.equal(canonica.href, 'https://zernio.com/api/v1/whatsapp/media/abc-123?accountId=acct_demo');
  // Query entrante ignorada: la peticion se reconstruye con el accountId propio.
  assert.equal(urlMediaCanonica('https://zernio.com/api/v1/whatsapp/media/abc-123?accountId=otro', 'acct_demo').searchParams.get('accountId'), 'acct_demo');
  assert.equal(urlMediaCanonica('https://zernio.com/api/v1/whatsapp/media/abc%2F1', 'a')?.pathname, '/api/v1/whatsapp/media/abc%2F1');
  for (const mala of [
    'https://evil.example/api/v1/whatsapp/media/abc',
    'https://zernio.com.evil.example/api/v1/whatsapp/media/abc',
    'https://api.zernio.com/api/v1/whatsapp/media/abc',
    'http://zernio.com/api/v1/whatsapp/media/abc',
    'https://zernio.com:444/api/v1/whatsapp/media/abc',
    'https://zernio.com/api/v1/inbox/conversations/c/messages',
    'https://zernio.com/api/v1/whatsapp/media/abc/extra',
    'https://zernio.com/api/v1/whatsapp/media/',
    'https://user:pass@zernio.com/api/v1/whatsapp/media/abc',
    'no-es-url'
  ]) assert.equal(urlMediaCanonica(mala, 'acct_demo'), null, mala);
});

test('una URL ajena nunca se descarga y el token no sale del host de Zernio', async (t) => {
  const base = baseTemporal(t);
  const registro = [];
  const resultado = await prepararAdjuntos([
    { type: 'image', url: 'https://cdn.evil.example/foto.png' },
    { type: 'audio', url: 'http://zernio.com/api/v1/whatsapp/media/abc' }
  ], configBase({ tmpDir: base, fetchImpl: fetchDoble({}, registro) }));
  assert.deepEqual(registro, []);
  // Sin bytes no hay familia detectada: la etiqueta usa el tipo declarado del webhook.
  assert.match(resultado, /\[Adjunto 1: image\] No disponible: la URL del adjunto no apunta al endpoint autenticado de Zernio/);
  assert.match(resultado, /\[Adjunto 2: audio\] No disponible: la URL del adjunto no apunta al endpoint autenticado de Zernio/);
});

test('la descarga lleva Bearer y accountId solo hacia zernio.com, con redirecciones bloqueadas', async (t) => {
  const base = baseTemporal(t);
  const registro = [];
  const resultado = await prepararAdjuntos([
    { type: 'image', url: 'https://zernio.com/api/v1/whatsapp/media/foto-1?bearer=engano' }
  ], configBase({
    tmpDir: base,
    fetchImpl: fetchDoble({ 'foto-1': new Response(PNG) }, registro)
  }));
  assert.equal(registro.length, 1);
  assert.equal(registro[0].url.href, 'https://zernio.com/api/v1/whatsapp/media/foto-1?accountId=acct_demo');
  assert.equal(registro[0].init.method, 'GET');
  assert.equal(registro[0].init.redirect, 'error');
  assert.equal(registro[0].init.headers.authorization, 'Bearer fake-zernio-key');
  assert.ok(registro[0].init.signal instanceof AbortSignal);
  assert.match(resultado, /\[Adjunto 1: imagen \(png\)\] No se pudo extraer texto: no hay OCR local disponible/);
});

// --- Extraccion real (sin dobles en el parseo) ---

test('TXT y CSV se extraen con el parser nativo y texto acotado (REAL)', async (t) => {
  const base = baseTemporal(t);
  const largo = 'x'.repeat(500);
  const resultado = await prepararAdjuntos([
    { type: 'file', url: URL_MEDIA('datos-1') },
    { type: 'file', url: URL_MEDIA('nota-2') }
  ], configBase({
    tmpDir: base,
    limites: { salidaPorAdjuntoChars: 80 },
    fetchImpl: fetchDoble({
      'datos-1': new Response('Nombre medidor,Consumo m3\nABC-123,42\nXYZ-9,7\n'),
      'nota-2': new Response(largo)
    })
  }));
  assert.match(resultado, /\[Adjunto 1: texto\] Contenido: Nombre medidor,Consumo m3 ABC-123,42 XYZ-9,7/);
  assert.match(resultado, /\[Adjunto 2: texto\] Contenido: x{10,}\.\.\. \(texto truncado\)/);
});

test('PDF con texto se extrae con pdftotext real del sistema (REAL)', { skip: !HAY_PDFTOTEXT && 'falta pdftotext/pdftoppm' }, async (t) => {
  const base = baseTemporal(t);
  const registro = [];
  const resultado = await prepararAdjuntos([{ type: 'file', url: URL_MEDIA('informe-1') }],
    configBase({ tmpDir: base, fetchImpl: fetchDoble({ 'informe-1': new Response(pdfConTexto()) }, registro) }));
  assert.match(resultado, /\[Adjunto 1: pdf\] Texto del PDF: LECTURA DEL MEDIDOR: 12345/);
  assert.equal(registro.length, 1);
});

test('PDF escaneado sin capa de texto avisa claramente que falta OCR (pdftotext REAL)', { skip: !HAY_PDFTOTEXT && 'falta pdftotext' }, async (t) => {
  const base = baseTemporal(t);
  const resultado = await prepararAdjuntos([{ type: 'file', url: URL_MEDIA('escaneado-1') }],
    configBase({
      tmpDir: base,
      binarios: { tesseract: '/usr/bin/tesseract-inexistente' },
      fetchImpl: fetchDoble({ 'escaneado-1': new Response(pdfEscaneado()) })
    }));
  assert.match(resultado, /\[Adjunto 1: pdf\] No se pudo extraer texto: el PDF no tiene capa de texto \(escaneado\) y no hay OCR local disponible/);
});

test('PDF escaneado con OCR disponible: pdftoppm real renderiza y tesseract DOBLE lee', { skip: !HAY_PDFTOTEXT && 'falta pdftotext/pdftoppm' }, async (t) => {
  const base = baseTemporal(t);
  const tesseract = scriptDoble(t, 'tesseract-doble.sh', TESSERACT_DOBLE);
  const resultado = await prepararAdjuntos([{ type: 'file', url: URL_MEDIA('escaneado-2') }],
    configBase({
      tmpDir: base,
      binarios: { tesseract },
      fetchImpl: fetchDoble({ 'escaneado-2': new Response(pdfEscaneado()) })
    }));
  assert.match(resultado, /\[Adjunto 1: pdf escaneado\] OCR: OCR DOBLE 42/);
});

test('imagen PNG/JPEG con OCR disponible: tesseract DOBLE (etiquetas y contenido)', async (t) => {
  const base = baseTemporal(t);
  const tesseract = scriptDoble(t, 'tesseract-doble.sh', TESSERACT_DOBLE);
  const resultado = await prepararAdjuntos([
    { type: 'image', url: URL_MEDIA('foto-1') },
    { type: 'image', url: URL_MEDIA('foto-2') }
  ], configBase({
    tmpDir: base,
    binarios: { tesseract },
    fetchImpl: fetchDoble({ 'foto-1': new Response(PNG), 'foto-2': new Response(JPEG) })
  }));
  assert.match(resultado, /\[Adjunto 1: imagen \(png\)\] OCR: OCR DOBLE 42/);
  assert.match(resultado, /\[Adjunto 2: imagen \(jpeg\)\] OCR: OCR DOBLE 42/);
});

test('imagen sin OCR local indica el motivo sin inventar contenido (doble de ruta)', async (t) => {
  const base = baseTemporal(t);
  const resultado = await prepararAdjuntos([{ type: 'image', url: URL_MEDIA('foto-3') }],
    configBase({
      tmpDir: base,
      binarios: { tesseract: '/usr/bin/tesseract-inexistente' },
      fetchImpl: fetchDoble({ 'foto-3': new Response(PNG) })
    }));
  assert.match(resultado, /\[Adjunto 1: imagen \(png\)\] No se pudo extraer texto: no hay OCR local disponible \(tesseract no instalado\)/);
});

test('formatos no soportados se reportan sin intentar extraer', async (t) => {
  const base = baseTemporal(t);
  const resultado = await prepararAdjuntos([
    { type: 'video', url: URL_MEDIA('clip-1') },
    { type: 'file', url: URL_MEDIA('cosa-2') }
  ], configBase({ tmpDir: base, fetchImpl: fetchDoble({ 'clip-1': new Response(MP4), 'cosa-2': new Response(Buffer.from([0, 1, 2, 3])) }) }));
  assert.match(resultado, /\[Adjunto 1: video \(mp4\)\] Formato no soportado para extraccion local en este canal\./);
  assert.match(resultado, /\[Adjunto 2: file \(desconocido\)\] Formato no soportado para extraccion local en este canal\./);
});

test('adjunto sin url o malformado explica el problema', async (t) => {
  const base = baseTemporal(t);
  const registro = [];
  const resultado = await prepararAdjuntos([
    { type: 'audio' },
    'no-objeto'
  ], configBase({ tmpDir: base, fetchImpl: fetchDoble({}, registro) }));
  assert.deepEqual(registro, []);
  assert.match(resultado, /\[Adjunto 1: audio\] No disponible: el adjunto no tiene el formato del webhook de Zernio\./);
  assert.match(resultado, /\[Adjunto 2: adjunto\] No disponible: el adjunto no tiene el formato del webhook de Zernio\./);
});

// --- Audio: transcripcion real ---

test('nota de voz: espeak-ng sintetiza, ffmpeg convierte y whisper-cli transcribe en espanol (REAL)', { skip: !HAY_AUDIO_REAL && 'faltan espeak-ng/ffmpeg/whisper-cli/modelo' }, async (t) => {
  const base = baseTemporal(t);
  const wav = join(base, 'habla.wav');
  const ogg = join(base, 'nota.ogg');
  execFileSync('/usr/bin/espeak-ng', ['-v', 'es', '-s', '130', '-w', wav, 'La lectura del medidor es doce.']);
  execFileSync(BINARIOS.ffmpeg, ['-y', '-loglevel', 'error', '-i', wav, '-c:a', 'libopus', '-b:a', '24k', ogg]);
  const registro = [];
  const resultado = await prepararAdjuntos([{ type: 'audio', url: URL_MEDIA('voz-1'), payload: { voice: true } }],
    configBase({ tmpDir: base, fetchImpl: fetchDoble({ 'voz-1': new Response(await readFile(ogg)) }, registro) }));
  // Todo el procesamiento fue local: la unica peticion HTTP fue al endpoint de Zernio.
  assert.deepEqual(registro.map((c) => c.url.hostname), ['zernio.com']);
  assert.match(resultado, /\[Adjunto 1: nota de voz \(ogg\)\] Transcripcion en espanol \(nota de voz\): /);
  assert.match(resultado, /lectura/i);
});

test('audio con whisper DOBLE verifica el cableado de la transcripcion (ffmpeg REAL)', { skip: !HAY_FFMPEG && 'falta ffmpeg' }, async (t) => {
  const base = baseTemporal(t);
  const whisper = scriptDoble(t, 'whisper-doble.sh', WHISPER_DOBLE);
  const resultado = await prepararAdjuntos([{ type: 'audio', url: URL_MEDIA('voz-2') }],
    configBase({
      tmpDir: base,
      binarios: { whisper },
      fetchImpl: fetchDoble({ 'voz-2': new Response(wavSilencio()) })
    }));
  assert.match(resultado, /\[Adjunto 1: audio \(wav\)\] Transcripcion en espanol: TRANSCRIPCION DOBLE/);
});

test('audio con whisper DOBLE silencioso reporta que no reconoce voz (ffmpeg REAL)', { skip: !HAY_FFMPEG && 'falta ffmpeg' }, async (t) => {
  const base = baseTemporal(t);
  const whisper = scriptDoble(t, 'whisper-vacio.sh', '#!/bin/sh\nexit 0\n');
  const resultado = await prepararAdjuntos([{ type: 'audio', url: URL_MEDIA('voz-3') }],
    configBase({
      tmpDir: base,
      binarios: { whisper },
      fetchImpl: fetchDoble({ 'voz-3': new Response(wavSilencio()) })
    }));
  assert.match(resultado, /\[Adjunto 1: audio \(wav\)\] Transcripcion en espanol: \(sin voz reconocible\)/);
});

test('whisper colgado se mata al limite de tiempo sin colgar el flujo (DOBLE + ffmpeg REAL)', { skip: !HAY_FFMPEG && 'falta ffmpeg' }, async (t) => {
  const base = baseTemporal(t);
  const lento = scriptDoble(t, 'whisper-lento.sh', WHISPER_LENTO);
  const inicio = Date.now();
  const resultado = await prepararAdjuntos([{ type: 'audio', url: URL_MEDIA('voz-4') }],
    configBase({
      tmpDir: base,
      binarios: { whisper: lento },
      limites: { whisperTimeoutMs: 700, ffmpegTimeoutMs: 8000 },
      fetchImpl: fetchDoble({ 'voz-4': new Response(wavSilencio()) })
    }));
  assert.match(resultado, /\[Adjunto 1: audio \(wav\)\] No se pudo extraer texto: whisper-cli excedio el tiempo limite \(700 ms\)\./);
  assert.ok(Date.now() - inicio < 15_000);
  await delay(300);
  const vivos = spawnSync('pgrep', ['-f', lento]);
  if (!vivos.error) assert.notEqual(vivos.status, 0, 'el proceso colgado sigue vivo');
});

test('sin modelo local de whisper la transcripcion se reporta como no disponible (ffmpeg REAL)', { skip: !HAY_FFMPEG && 'falta ffmpeg' }, async (t) => {
  const base = baseTemporal(t);
  const whisper = scriptDoble(t, 'whisper-doble.sh', WHISPER_DOBLE);
  const resultado = await prepararAdjuntos([{ type: 'audio', url: URL_MEDIA('voz-5') }],
    configBase({
      tmpDir: base,
      binarios: { whisper, modeloWhisper: '/no/hay/modelo.bin' },
      fetchImpl: fetchDoble({ 'voz-5': new Response(wavSilencio()) })
    }));
  assert.match(resultado, /\[Adjunto 1: audio \(wav\)\] No se pudo extraer texto: el modelo local de transcripcion no esta disponible\./);
});

// --- Descarga: fallos explicados (dobles de transporte) ---

test('fallos de descarga se explican por archivo: HTTP, tamano y tiempo', async (t) => {
  const base = baseTemporal(t);
  const grande = new Response(new ReadableStream({
    start(control) {
      control.enqueue(new Uint8Array(48));
      control.enqueue(new Uint8Array(48));
      control.enqueue(new Uint8Array(48));
      control.close();
    }
  }));
  const colgado = (url, init) => new Promise((_, reject) => {
    // Temporizador referenciado: AbortSignal.timeout() no mantiene vivo el loop
    // de eventos, y sin el las pruebas siguientes se cancelan al drenar el loop.
    const red = setTimeout(() => reject(new Error('doble: nunca aborto')), 5000);
    init.signal.addEventListener('abort', () => { clearTimeout(red); reject(init.signal.reason); }, { once: true });
  });
  const resultado = await prepararAdjuntos([
    { type: 'file', url: URL_MEDIA('ido-1') },
    { type: 'file', url: URL_MEDIA('pesado-2') },
    { type: 'file', url: URL_MEDIA('lento-3') }
  ], configBase({
    tmpDir: base,
    limites: { descargaMaxBytes: 64, descargaTimeoutMs: 120 },
    fetchImpl: fetchDoble({ 'ido-1': new Response(null, { status: 404 }), 'pesado-2': grande, 'lento-3': colgado })
  }));
  assert.match(resultado, /\[Adjunto 1: file\] No disponible: la descarga fallo \(HTTP 404\)\./);
  assert.match(resultado, /\[Adjunto 2: file\] No disponible: el archivo supera el limite de descarga\./);
  assert.match(resultado, /\[Adjunto 3: file\] No disponible: la descarga excedio el tiempo limite\./);
});

// --- Acotado global, cantidad y limpieza ---

test('procesa como maximo maxAdjuntos y avisa los omitidos', async (t) => {
  const base = baseTemporal(t);
  const registro = [];
  const resultado = await prepararAdjuntos(
    Array.from({ length: 6 }, (_, i) => ({ type: 'file', url: URL_MEDIA(`txt-${i}`) })),
    configBase({ tmpDir: base, fetchImpl: fetchDoble({ '*': () => new Response('contenido a') }, registro) })
  );
  assert.equal(registro.length, 4);
  assert.match(resultado, /\[Adjunto 4: texto\] Contenido: contenido a/);
  assert.match(resultado, /\[Se omitieron 2 adjuntos adicionales: maximo 4 por mensaje\.\]$/);
});

test('la salida total queda acotada al limite configurado', async (t) => {
  const base = baseTemporal(t);
  const resultado = await prepararAdjuntos(
    Array.from({ length: 3 }, (_, i) => ({ type: 'file', url: URL_MEDIA(`largo-${i}`) })),
    configBase({
      tmpDir: base,
      limites: { salidaTotalChars: 200 },
      fetchImpl: fetchDoble({ '*': () => new Response('y'.repeat(900)) })
    })
  );
  assert.ok(resultado.length <= 200, `salida de ${resultado.length} caracteres`);
  assert.ok(resultado.endsWith('[Texto de adjuntos truncado: limite de 200 caracteres.]'));
});

test('el directorio temporal privado se limpia despues de cada llamada', async (t) => {
  const base = baseTemporal(t);
  await prepararAdjuntos([{ type: 'file', url: URL_MEDIA('limpio-1') }],
    configBase({ tmpDir: base, fetchImpl: fetchDoble({ 'limpio-1': new Response('hola') }) }));
  await prepararAdjuntos([{ type: 'file', url: URL_MEDIA('roto-2') }],
    configBase({ tmpDir: base, fetchImpl: fetchDoble({ 'roto-2': new Response(null, { status: 500 }) }) }));
  assert.deepEqual(readdirSync(base), []);
});
