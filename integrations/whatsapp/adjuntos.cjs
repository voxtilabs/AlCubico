'use strict';

// Adjuntos de WhatsApp (Zernio): descarga autenticada y extraccion LOCAL de texto
// para entregarle al agente un texto acotado, con fallos por archivo explicados.
//
// Contrato revisado en el OpenAPI oficial de Zernio (https://zernio.com/openapi.json):
// - InboxWebhookMessage.attachments[] = { type: image|video|file|sticker|audio|share,
//   url, payload: { voice: boolean } }. En WhatsApp entrante, `url` apunta al
//   endpoint autenticado GET /v1/whatsapp/media/{mediaId}, que exige `accountId`
//   (query) y `Authorization: Bearer <API key>`.
//
// Reglas de seguridad de este modulo:
// - La URL entrante solo se acepta si coincide exactamente con ese endpoint en
//   https://zernio.com. La peticion se reconstruye desde cero con el accountId
//   propio: el token de Zernio nunca viaja a otro host y no se descargan enlaces
//   arbitrarios. fetch con redirect: 'error' (redirecciones bloqueadas).
// - Todo el procesamiento es local (ffmpeg, whisper-cli, pdftotext, pdftoppm y
//   tesseract si existe). Ningun archivo sale a terceros.
// - Cada llamada trabaja en un directorio temporal privado unico (mkdtemp 0700,
//   nombres genericos sin datos del usuario) que siempre se borra al terminar.
// - Limites: tamano y tiempo de descarga, tiempo y prioridad CPU por proceso
//   (nice + hilos acotados de whisper), paginas de PDF y caracteres de salida.
// - Los fallos por archivo se explican en el texto devuelto; nunca se inventa
//   contenido. Lo que no se puede extraer se dice claramente.

const { spawn } = require('node:child_process');
const { accessSync, constants: fsConstants } = require('node:fs');
const { mkdtemp, readFile, readdir, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { isAbsolute, join } = require('node:path');

const HOST_MEDIA = 'zernio.com';
const BASE_MEDIA = `https://${HOST_MEDIA}/api/v1/whatsapp/media/`;
const RUTA_MEDIA = /^\/api\/v1\/whatsapp\/media\/([^/]+)$/;
const ENV_HIJOS = { PATH: '/usr/bin:/bin:/usr/local/bin', LC_ALL: 'C.UTF-8' };

// Binarios del sistema; solo se pueden sobreescribir con rutas absolutas
// (las pruebas usan esa via para inyectar dobles y ejercitar los limites).
const BINARIOS = {
  ffmpeg: '/usr/bin/ffmpeg',
  ffprobe: '/usr/bin/ffprobe',
  whisper: '/usr/bin/whisper-cli',
  modeloWhisper: '/root/.cache/whisper-models/ggml-small.bin',
  pdftotext: '/usr/bin/pdftotext',
  pdftoppm: '/usr/bin/pdftoppm',
  tesseract: '/usr/bin/tesseract',
  nice: '/usr/bin/nice'
};

const LIMITES = {
  maxAdjuntos: 4,
  descargaMaxBytes: 16 * 1024 * 1024,
  descargaTimeoutMs: 20_000,
  audioMaxSeg: 30,
  whisperHilos: 4,
  pdfMaxPaginas: 10,
  ocrMaxPaginas: 3,
  textoMaxBytes: 512 * 1024,
  salidaPorAdjuntoChars: 1500,
  salidaTotalChars: 3000,
  ffmpegTimeoutMs: 30_000,
  whisperTimeoutMs: 300_000,
  pdfTimeoutMs: 20_000,
  renderTimeoutMs: 60_000,
  ocrTimeoutMs: 90_000
};

// Techos duros: ninguna configuracion puede relajar los limites mas alla de esto.
const TECHOS = {
  maxAdjuntos: 16,
  descargaMaxBytes: 64 * 1024 * 1024,
  descargaTimeoutMs: 120_000,
  audioMaxSeg: 600,
  whisperHilos: 16,
  pdfMaxPaginas: 50,
  ocrMaxPaginas: 10,
  textoMaxBytes: 2 * 1024 * 1024,
  salidaPorAdjuntoChars: 8000,
  salidaTotalChars: 16_000,
  ffmpegTimeoutMs: 300_000,
  whisperTimeoutMs: 600_000,
  pdfTimeoutMs: 120_000,
  renderTimeoutMs: 300_000,
  ocrTimeoutMs: 300_000
};

const isId = (v) => typeof v === 'string' && v.length > 0 && v.length <= 512 && !/[^\x21-\x7e]/.test(v);
const esClave = (v) => typeof v === 'string' && v.length > 0 && v.length <= 4096 && !/[^\x21-\x7e]/.test(v);

function fallo(code, detalle) {
  return { code, detalle };
}

// --- Deteccion de formato por bytes magicos (nunca confiamos en el tipo declarado) ---

function esTextoPlano(buf) {
  if (buf.length === 0) return false;
  let texto;
  try { texto = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { return false; }
  for (let i = 0; i < texto.length; i++) {
    const c = texto.charCodeAt(i);
    if (c === 0 || (c < 32 && c !== 9 && c !== 10 && c !== 13)) return false;
  }
  return true;
}

function detectarFormato(buf) {
  const ascii = (ini, fin) => buf.subarray(ini, fin).toString('latin1');
  if (buf.length >= 4 && ascii(0, 4) === '%PDF') return 'pdf';
  if (buf.length >= 4 && ascii(0, 4) === 'OggS') return 'ogg';
  if (buf.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE') return 'wav';
  if (buf.length >= 4 && ascii(0, 4) === 'fLaC') return 'flac';
  if (buf.length >= 3 && ascii(0, 3) === 'ID3') return 'mp3';
  if (buf.length >= 2 && buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return 'mp3';
  if (buf.length >= 12 && ascii(4, 8) === 'ftyp') return 'mp4';
  if (buf.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'webp';
  if (buf.length >= 8 && buf[0] === 0x89 && ascii(1, 4) === 'PNG') return 'png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (esTextoPlano(buf)) return 'texto';
  return 'desconocido';
}

// Familia de extraccion segun bytes magicos; el tipo declarado solo desambigua mp4.
function clasificar(buf, tipoDeclarado) {
  const formato = detectarFormato(buf);
  const familia = {
    pdf: 'pdf', ogg: 'audio', wav: 'audio', flac: 'audio', mp3: 'audio',
    png: 'imagen', jpeg: 'imagen', webp: 'imagen', texto: 'texto',
    mp4: tipoDeclarado === 'audio' ? 'audio' : 'multimedia',
    desconocido: 'desconocido'
  }[formato];
  return { formato, familia };
}

// --- URL: solo el endpoint autenticado de Zernio, reconstruido desde cero ---

function urlMediaCanonica(url, accountId) {
  if (typeof url !== 'string' || url.length > 2048) return null;
  let u;
  try { u = new URL(url); } catch { return null; }
  // Host exacto, HTTPS, sin credenciales ni puerto. Query y hash se ignoran:
  // la peticion se reconstruye por completo a continuacion con el accountId propio.
  if (u.protocol !== 'https:' || u.hostname !== HOST_MEDIA || u.username || u.password || u.port) return null;
  const m = RUTA_MEDIA.exec(u.pathname);
  if (!m) return null;
  let id;
  try { id = decodeURIComponent(m[1]); } catch { return null; }
  if (!isId(id)) return null;
  return new URL(`${BASE_MEDIA}${encodeURIComponent(id)}?accountId=${encodeURIComponent(accountId)}`);
}

// --- Descarga autenticada (token solo hacia zernio.com, redirecciones bloqueadas) ---

async function descargar(url, ctx) {
  const signal = AbortSignal.timeout(ctx.limites.descargaTimeoutMs);
  let respuesta;
  try {
    respuesta = await ctx.fetchImpl(url, {
      method: 'GET',
      headers: { authorization: `Bearer ${ctx.config.zernioKey}` },
      redirect: 'error',
      signal
    });
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') throw fallo('descarga_tiempo');
    throw fallo('descarga_fallo');
  }
  if (!respuesta.ok) {
    if (respuesta.body) void respuesta.body.cancel().catch(() => {});
    throw fallo('descarga_http', respuesta.status);
  }
  const porCabecera = Number(respuesta.headers?.get?.('content-length'));
  if (porCabecera > ctx.limites.descargaMaxBytes) {
    if (respuesta.body) void respuesta.body.cancel().catch(() => {});
    throw fallo('descarga_grande');
  }
  if (!respuesta.body) {
    const buf = Buffer.from(await respuesta.arrayBuffer());
    if (buf.byteLength > ctx.limites.descargaMaxBytes) throw fallo('descarga_grande');
    return buf;
  }
  const partes = [];
  let bytes = 0;
  for await (const parte of respuesta.body) {
    bytes += parte.byteLength;
    if (bytes > ctx.limites.descargaMaxBytes) {
      void respuesta.body.cancel().catch(() => {});
      throw fallo('descarga_grande');
    }
    partes.push(parte);
  }
  return Buffer.concat(partes, bytes);
}

// --- Ejecucion aislada de parsers externos (argv sin shell, env minimo, nice, kill por tiempo) ---

function ejecutar(nombre, binario, args, timeoutMs, nicePath) {
  return new Promise((resolve, reject) => {
    const argv = nicePath ? ['-n', '10', binario, ...args] : args;
    const comando = nicePath || binario;
    const hijo = spawn(comando, argv, { detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: ENV_HIJOS });
    let terminado = false;
    let stdout = '';
    let stderr = '';
    const guardar = (actual, dato) => (actual.length < 4096 ? actual + String(dato) : actual);
    const timer = setTimeout(() => {
      if (terminado) return;
      terminado = true;
      try { process.kill(-hijo.pid, 'SIGKILL'); } catch { try { hijo.kill('SIGKILL'); } catch { /* ya murio */ } }
      reject(fallo('tarea_tiempo', `${nombre} excedio el tiempo limite (${timeoutMs} ms)`));
    }, timeoutMs);
    hijo.stdout.on('data', (d) => { stdout = guardar(stdout, d); });
    hijo.stderr.on('data', (d) => { stderr = guardar(stderr, d); });
    hijo.once('error', (error) => {
      if (terminado) return;
      terminado = true;
      clearTimeout(timer);
      reject(fallo('binario_falta', error?.code === 'ENOENT' ? `${nombre} no esta disponible en este entorno` : `${nombre} no se pudo ejecutar`));
    });
    hijo.once('close', (code) => {
      if (terminado) return;
      terminado = true;
      clearTimeout(timer);
      resolve({ code, stdout: stdout.trim(), stderr: stderr.trim() });
    });
  });
}

function ejecutable(ruta) {
  try { accessSync(ruta, fsConstants.X_OK); return true; } catch { return false; }
}

function legible(ruta) {
  try { accessSync(ruta, fsConstants.R_OK); return true; } catch { return false; }
}

// --- Normalizacion y acotado del texto extraido ---

function normalizar(texto) {
  return String(texto).replace(/\s+/g, ' ').trim();
}

function acotar(texto, maxChars) {
  if (texto.length <= maxChars) return texto;
  return `${texto.slice(0, Math.max(0, maxChars - 20)).trimEnd()}... (texto truncado)`;
}

// --- Extractores por familia (todo local, sin terceros) ---

async function duracionAudio(entrada, ctx) {
  if (!ejecutable(ctx.binarios.ffprobe)) return null;
  try {
    const r = await ejecutar('ffprobe', ctx.binarios.ffprobe,
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', entrada],
      Math.min(ctx.limites.ffmpegTimeoutMs, 10_000), false);
    if (r.code !== 0) return null;
    const valor = Number(r.stdout.split('\n')[0]);
    return Number.isFinite(valor) && valor > 0 ? valor : null;
  } catch {
    return null; // informativo: el recorte duro lo pone ffmpeg con -t
  }
}

async function extraerAudio(entrada, ctx, dir, esVoz) {
  const { limites, binarios, nicePath } = ctx;
  const wav = join(dir, 'audio16.wav');
  const duracionSeg = await duracionAudio(entrada, ctx);
  const r = await ejecutar('ffmpeg', binarios.ffmpeg,
    ['-nostdin', '-loglevel', 'error', '-y', '-i', entrada, '-vn', '-ac', '1', '-ar', '16000',
      '-t', String(limites.audioMaxSeg), wav],
    limites.ffmpegTimeoutMs, nicePath);
  if (r.code !== 0) throw fallo('audio_fallo');
  if (!legible(binarios.modeloWhisper)) throw fallo('modelo_falta');
  const prefijo = join(dir, 'transcripcion');
  const w = await ejecutar('whisper-cli', binarios.whisper,
    ['-m', binarios.modeloWhisper, '-l', 'es', '-f', wav, '-otxt', '-of', prefijo, '-nt', '-np',
      '-t', String(limites.whisperHilos)],
    limites.whisperTimeoutMs, nicePath);
  if (w.code !== 0) throw fallo('transcripcion_fallo');
  const texto = normalizar(await readFile(`${prefijo}.txt`, 'utf8').catch(() => ''));
  const idioma = 'Transcripcion en espanol';
  const recorte = duracionSeg != null && duracionSeg > limites.audioMaxSeg
    ? ` (primeros ${limites.audioMaxSeg} s de ${Math.round(duracionSeg)} s)` : '';
  const tipo = esVoz ? ' (nota de voz)' : '';
  return { prefijo: `${idioma}${recorte}${tipo}`, contenido: texto || '(sin voz reconocible)' };
}

async function ocrImagen(rutaImagen, prefijoSalida, ctx) {
  const r = await ejecutar('tesseract', ctx.binarios.tesseract,
    [rutaImagen, prefijoSalida, '-l', 'spa'], ctx.limites.ocrTimeoutMs, ctx.nicePath);
  if (r.code !== 0) throw fallo('ocr_fallo');
  return normalizar(await readFile(`${prefijoSalida}.txt`, 'utf8').catch(() => ''));
}

async function extraerImagen(entrada, formato, ctx, dir) {
  if (!ejecutable(ctx.binarios.tesseract)) throw fallo('ocr_no_disponible');
  let imagen = entrada;
  let formatoFinal = formato;
  if (formato === 'webp') {
    const destino = join(dir, 'imagen.png');
    const r = await ejecutar('ffmpeg', ctx.binarios.ffmpeg,
      ['-nostdin', '-loglevel', 'error', '-y', '-i', entrada, '-frames:v', '1', destino],
      ctx.limites.ffmpegTimeoutMs, ctx.nicePath);
    if (r.code !== 0) throw fallo('imagen_fallo');
    imagen = destino;
    formatoFinal = 'png';
  }
  return { formato: formatoFinal, contenido: await ocrImagen(imagen, join(dir, 'ocr'), ctx) };
}

async function extraerPdf(entrada, ctx, dir) {
  const { limites, binarios, nicePath } = ctx;
  const salidaTxt = join(dir, 'pdftotext.txt');
  const r = await ejecutar('pdftotext', binarios.pdftotext,
    ['-enc', 'UTF-8', '-l', String(limites.pdfMaxPaginas), entrada, salidaTxt],
    limites.pdfTimeoutMs, nicePath);
  if (r.code !== 0) throw fallo('pdf_fallo');
  const texto = normalizar(await readFile(salidaTxt, 'utf8').catch(() => ''));
  if (texto.length >= 20) return { etiqueta: 'pdf', prefijo: 'Texto del PDF', contenido: texto };

  // Sin capa de texto: probablemente escaneado. Render local + OCR si hay backend.
  if (!ejecutable(binarios.tesseract)) throw fallo('pdf_escaneado_sin_ocr');
  const rRender = await ejecutar('pdftoppm', binarios.pdftoppm,
    ['-png', '-r', '150', '-f', '1', '-l', String(Math.min(limites.ocrMaxPaginas, limites.pdfMaxPaginas)),
      entrada, join(dir, 'pag')],
    limites.renderTimeoutMs, nicePath);
  if (rRender.code !== 0) throw fallo('render_fallo');
  const paginas = (await readdir(dir)).filter((n) => /^pag-\d+\.png$/.test(n))
    .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));
  if (paginas.length === 0) throw fallo('render_vacio');
  const trozos = [];
  for (const [i, pagina] of paginas.entries()) {
    trozos.push(await ocrImagen(join(dir, pagina), join(dir, `ocr-${i}`), ctx));
    if (trozos.join(' ').length >= limites.salidaPorAdjuntoChars) break;
  }
  const textoOcr = normalizar(trozos.join(' '));
  if (!textoOcr) return { etiqueta: 'pdf escaneado', prefijo: 'OCR', contenido: '(OCR sin texto reconocible)' };
  return { etiqueta: 'pdf escaneado', prefijo: 'OCR', contenido: textoOcr };
}

async function extraerTexto(buf, ctx) {
  let texto = new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, ctx.limites.textoMaxBytes));
  if (texto.charCodeAt(0) === 0xfeff) texto = texto.slice(1);
  const normal = normalizar(texto);
  if (!normal) throw fallo('texto_vacio');
  return { prefijo: 'Contenido', contenido: normal };
}

// --- Lineas de resultado ---

function etiquetaDe(tipoDeclarado, familia, formato, esVoz) {
  if (familia === 'audio') return esVoz ? 'nota de voz' : 'audio';
  if (familia === 'imagen') return 'imagen';
  if (familia === 'pdf') return 'pdf';
  if (familia === 'texto') return 'texto';
  if (typeof tipoDeclarado === 'string' && tipoDeclarado) return tipoDeclarado;
  return 'adjunto';
}

function lineaOk(indice, etiqueta, prefijo, contenido, maxChars) {
  return `[Adjunto ${indice}: ${etiqueta}] ${prefijo}: ${acotar(contenido, maxChars)}`;
}

function motivo(error) {
  switch (error?.code) {
    case 'adjunto_invalido': return 'el adjunto no tiene el formato del webhook de Zernio';
    case 'url': return 'la URL del adjunto no apunta al endpoint autenticado de Zernio; se descarto sin descargar';
    case 'descarga_http': return `la descarga fallo (HTTP ${error.detalle})`;
    case 'descarga_grande': return 'el archivo supera el limite de descarga';
    case 'descarga_tiempo': return 'la descarga excedio el tiempo limite';
    case 'descarga_fallo': return 'la descarga fallo';
    case 'tarea_tiempo': return String(error.detalle);
    case 'binario_falta': return String(error.detalle);
    case 'audio_fallo': return 'no se pudo convertir el audio';
    case 'modelo_falta': return 'el modelo local de transcripcion no esta disponible';
    case 'transcripcion_fallo': return 'la transcripcion fallo';
    case 'pdf_fallo': return 'no se pudo leer el PDF (protegido o corrupto)';
    case 'pdf_escaneado_sin_ocr':
      return 'el PDF no tiene capa de texto (escaneado) y no hay OCR local disponible (tesseract no instalado)';
    case 'render_fallo': return 'no se pudo renderizar el PDF escaneado';
    case 'render_vacio': return 'el PDF escaneado no genero paginas para OCR';
    case 'ocr_no_disponible': return 'no hay OCR local disponible (tesseract no instalado)';
    case 'ocr_fallo': return 'el OCR fallo (revisar tesseract y su idioma spa)';
    case 'imagen_fallo': return 'no se pudo convertir la imagen';
    case 'texto_vacio': return 'el archivo de texto esta vacio';
    case 'formato': return `formato ${error.detalle} no soportado para extraccion local`;
    default: return 'no se pudo procesar el archivo';
  }
}

function lineaFallo(indice, etiqueta, error) {
  if (error?.code === 'formato') return `[Adjunto ${indice}: ${etiqueta}] Formato no soportado para extraccion local en este canal.`;
  const base = error?.code === 'url' || String(error?.code).startsWith('descarga_') || error?.code === 'adjunto_invalido'
    ? 'No disponible' : 'No se pudo extraer texto';
  return `[Adjunto ${indice}: ${etiqueta}] ${base}: ${motivo(error)}.`;
}

// --- Configuracion ---

function cargarCtx(config) {
  if (config == null || typeof config !== 'object' || Array.isArray(config)) throw new Error('config');
  if (!isId(config.accountId)) throw new Error('accountId');
  if (!esClave(config.zernioKey)) throw new Error('zernioKey');
  if (config.fetchImpl !== undefined && typeof config.fetchImpl !== 'function') throw new Error('fetchImpl');
  const limites = { ...LIMITES };
  if (config.limites !== undefined) {
    if (config.limites == null || typeof config.limites !== 'object' || Array.isArray(config.limites)) throw new Error('limites');
    for (const [k, v] of Object.entries(config.limites)) {
      if (!(k in LIMITES)) throw new Error(`limites.${k}`);
      if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0 || v > TECHOS[k]) throw new Error(`limites.${k}`);
      limites[k] = v;
    }
  }
  const binarios = { ...BINARIOS };
  if (config.binarios !== undefined) {
    if (config.binarios == null || typeof config.binarios !== 'object' || Array.isArray(config.binarios)) throw new Error('binarios');
    for (const [k, v] of Object.entries(config.binarios)) {
      if (!(k in BINARIOS)) throw new Error(`binarios.${k}`);
      if (typeof v !== 'string' || !v || !isAbsolute(v)) throw new Error(`binarios.${k}`);
      binarios[k] = v;
    }
  }
  const baseTemporal = config.tmpDir ?? tmpdir();
  if (typeof baseTemporal !== 'string' || !isAbsolute(baseTemporal)) throw new Error('tmpDir');
  const nicePath = ejecutable(binarios.nice) ? binarios.nice : null;
  return { config, limites, binarios, nicePath, baseTemporal, fetchImpl: config.fetchImpl ?? fetch };
}

// --- Funcion publica ---

async function prepararAdjuntos(attachments, config) {
  // Eventos sin el campo attachments (ausente en JSON) se tratan como "sin adjuntos".
  if (attachments == null) return '';
  if (!Array.isArray(attachments)) throw new TypeError('attachments');
  const ctx = cargarCtx(config);
  if (attachments.length === 0) return '';
  const exceso = Math.max(0, attachments.length - ctx.limites.maxAdjuntos);
  const activos = attachments.slice(0, ctx.limites.maxAdjuntos);
  const dir = await mkdtemp(join(ctx.baseTemporal, 'wx-adj-'));
  let lineas;
  try {
    lineas = [];
    for (const [i, adjunto] of activos.entries()) {
      lineas.push(await procesarAdjunto(adjunto, i + 1, ctx, dir));
    }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
  if (exceso > 0) {
    lineas.push(`[Se omitieron ${exceso} adjuntos adicionales: maximo ${ctx.limites.maxAdjuntos} por mensaje.]`);
  }
  let salida = lineas.join('\n');
  if (salida.length > ctx.limites.salidaTotalChars) {
    const aviso = `\n[Texto de adjuntos truncado: limite de ${ctx.limites.salidaTotalChars} caracteres.]`;
    salida = salida.slice(0, ctx.limites.salidaTotalChars - aviso.length).trimEnd() + aviso;
  }
  return salida;
}

async function procesarAdjunto(adjunto, indice, ctx, dir) {
  const tipoDeclarado = adjunto?.type;
  const esVoz = adjunto?.payload?.voice === true;
  const esObjeto = adjunto != null && typeof adjunto === 'object' && !Array.isArray(adjunto);
  if (!esObjeto || typeof adjunto.url !== 'string') {
    return lineaFallo(indice, etiquetaDe(tipoDeclarado, 'desconocido', 'desconocido', esVoz), fallo('adjunto_invalido'));
  }
  const url = urlMediaCanonica(adjunto.url, ctx.config.accountId);
  if (!url) {
    return lineaFallo(indice, etiquetaDe(tipoDeclarado, 'desconocido', 'desconocido', esVoz), fallo('url'));
  }
  let buffer;
  try {
    buffer = await descargar(url, ctx);
  } catch (error) {
    return lineaFallo(indice, etiquetaDe(tipoDeclarado, 'desconocido', 'desconocido', esVoz), error);
  }
  const { formato, familia } = clasificar(buffer, tipoDeclarado);
  const etiqueta = familia === 'pdf' || familia === 'texto'
    ? etiquetaDe(tipoDeclarado, familia, formato, esVoz)
    : `${etiquetaDe(tipoDeclarado, familia, formato, esVoz)} (${formato})`;
  const entrada = join(dir, `a${indice}.bin`);
  await writeFile(entrada, buffer);
  try {
    if (familia === 'audio') {
      const r = await extraerAudio(entrada, ctx, dir, esVoz);
      return lineaOk(indice, etiqueta, r.prefijo, r.contenido, ctx.limites.salidaPorAdjuntoChars);
    }
    if (familia === 'pdf') {
      const r = await extraerPdf(entrada, ctx, dir);
      return lineaOk(indice, r.etiqueta, r.prefijo, r.contenido, ctx.limites.salidaPorAdjuntoChars);
    }
    if (familia === 'imagen') {
      const r = await extraerImagen(entrada, formato, ctx, dir);
      return lineaOk(indice, `imagen (${r.formato})`, 'OCR', r.contenido, ctx.limites.salidaPorAdjuntoChars);
    }
    if (familia === 'texto') {
      const r = await extraerTexto(buffer, ctx);
      return lineaOk(indice, etiqueta, r.prefijo, r.contenido, ctx.limites.salidaPorAdjuntoChars);
    }
    return lineaFallo(indice, etiqueta, fallo('formato', formato));
  } catch (error) {
    return lineaFallo(indice, etiqueta, error);
  }
}

module.exports = { prepararAdjuntos, detectarFormato, clasificar, urlMediaCanonica, LIMITES, BINARIOS };
