'use strict';

const { createHash } = require('node:crypto');
const { closeSync, constants, fstatSync, openSync, realpathSync, statSync } = require('node:fs');
const { createServer } = require('node:http');
const { isAbsolute, join, sep } = require('node:path');
const { verificarFirmaZernio, extraerEventoId } = require('../../lib/firma.ts');
const { crearChat, enviarTexto, MAX_TEXT_BYTES } = require('./transporte.cjs');

const WEBHOOK_PATH = '/webhooks/zernio/whatsapp';
const MAX_BODY = 128 * 1024;
const MAX_AGE_MS = 5 * 60_000;
const E164 = /^\+[1-9]\d{1,14}$/;
const isId = (v) => typeof v === 'string' && v.length > 0 && v.length <= 512 && !/[^\x21-\x7e]/.test(v);
const isPathId = (v) => isId(v) && v !== '.' && v !== '..' && !/[/%\\]/.test(v);
const sha = (...fields) => createHash('sha256').update(JSON.stringify(fields)).digest('hex');

function cargarConfig(env) {
  if (env.WHATSAPP_BRIDGE_ENABLED !== '1') return null;
  function required(name, valid) {
    const value = env[name];
    if (typeof value !== 'string' || !valid(value)) throw new Error(name);
    return value;
  }
  const key = (v) => v.length > 0 && v.length <= 4096 && !/[^\x21-\x7e]/.test(v);
  const liteBase = required('WHATSAPP_LITELLM_BASE_URL', (v) => {
    if (!v || v !== v.trim() || v.includes('?') || v.includes('#')) return false;
    try {
      const u = new URL(v);
      return !u.username && !u.password && u.hostname && (u.protocol === 'https:' ||
        (u.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(u.hostname)));
    } catch {
      return false;
    }
  });
  const port = env.WHATSAPP_BRIDGE_PORT ?? '8787';
  if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) throw new Error('WHATSAPP_BRIDGE_PORT');
  return {
    port: Number(port),
    accountId: required('WHATSAPP_ZERNIO_ACCOUNT_ID', isId),
    sender: required('WHATSAPP_TEST_SENDER', (v) => E164.test(v)),
    conversationId: required('WHATSAPP_TEST_CONVERSATION_ID', isPathId),
    webhookSecret: required('WHATSAPP_ZERNIO_WEBHOOK_SECRET', key),
    zernioKey: required('WHATSAPP_ZERNIO_API_KEY', key),
    liteBase: new URL(liteBase).href.replace(/\/+$/, ''),
    liteKey: required('WHATSAPP_LITELLM_API_KEY', key),
    modelo: required('WHATSAPP_LITELLM_MODEL', isId),
    stateDir: env.WHATSAPP_STATE_DIR ? required('WHATSAPP_STATE_DIR', isAbsolute) : undefined
  };
}

function abrirRegistro(stateDir) {
  const { DatabaseSync } = require('node:sqlite');
  const dir = realpathSync(stateDir);
  const repo = realpathSync(join(__dirname, '../..'));
  const owner = process.geteuid();
  const dirStat = statSync(dir);
  if (dir === repo || dir.startsWith(repo + sep) || !dirStat.isDirectory() ||
      dirStat.uid !== owner || (dirStat.mode & 0o077) !== 0) throw new Error('state_dir');
  const path = join(dir, 'whatsapp-claims.sqlite');
  const fd = openSync(path, constants.O_NOFOLLOW | constants.O_NONBLOCK | constants.O_CREAT | constants.O_RDWR, 0o600);
  try {
    const file = fstatSync(fd);
    if (!file.isFile() || file.uid !== owner || file.nlink !== 1 || (file.mode & 0o077) !== 0) throw new Error('state_file');
  } finally {
    closeSync(fd);
  }
  const db = new DatabaseSync(path);
  try {
    db.exec(`PRAGMA busy_timeout = 200;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS claims (message_key TEXT PRIMARY KEY, event_key TEXT NOT NULL UNIQUE) STRICT;`);
    const find = db.prepare('SELECT 1 FROM claims WHERE message_key = ? OR event_key = ?');
    const insert = db.prepare('INSERT INTO claims VALUES (?, ?) ON CONFLICT DO NOTHING');
    return {
      has: ({ messageKey, eventKey }) => Boolean(find.get(messageKey, eventKey)),
      claim: ({ messageKey, eventKey }) => insert.run(messageKey, eventKey).changes === 1,
      close: () => db.close()
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

function eventoPermitido(payload, config, now, multimedia = false) {
  const { message, account, conversation, metadata } = payload;
  if (payload.event !== 'message.received' || payload.test !== undefined || payload.truncated !== undefined ||
      account?.platform !== 'whatsapp' || account.id !== config.accountId ||
      (account.accountId !== undefined && account.accountId !== config.accountId) || message?.platform !== 'whatsapp' ||
      message.direction !== 'incoming' || message.sentVia !== null || message.source === 'whatsapp_business_app' ||
      ['automationId', 'workflowId', 'executionId', 'broadcastId', 'sequenceId'].some((k) => message[k] != null)) return null;

  const senderId = config.sender.slice(1);
  // Groups use the very same API. Only an explicitly verified direct chat is eligible.
  if (message.sender?.phoneNumber !== config.sender || message.sender.id !== senderId ||
      conversation?.participantId !== senderId || conversation.id !== config.conversationId ||
      message.conversationId !== conversation.id) return null;

  const attachments = message.attachments;
  const text = message.text ?? '';
  if (!isId(message.id) || !isId(message.platformMessageId) || !Array.isArray(attachments) ||
      typeof text !== 'string' || Buffer.byteLength(text) > MAX_TEXT_BYTES ||
      (!multimedia && (attachments.length || message.unsupported)) ||
      (!text.trim() && !attachments.length && !message.unsupported) ||
      (metadata != null && (typeof metadata !== 'object' || Array.isArray(metadata) ||
        Object.keys(metadata).some((key) => key !== 'standby' || metadata[key] !== false)))) return null;
  const parts = attachments.slice(0, 4).map(a => ({
    type: typeof a?.type === 'string' ? a.type.slice(0, 40) : 'unsupported',
    url: typeof a?.url === 'string' && a.url.length <= 2048 ? a.url : '',
    mimeType: typeof a?.mimeType === 'string' ? a.mimeType.slice(0, 120) : '',
  }));
  const fresh = (value) => {
    if (typeof value !== 'string' || value.length > 40) return false;
    const age = now - Date.parse(value);
    return age >= -60_000 && age <= MAX_AGE_MS;
  };
  if (!fresh(message.sentAt) || !fresh(payload.timestamp)) return null;

  return {
    conversationId: message.conversationId,
    accountId:config.accountId, platformMessageId:message.platformMessageId,
    sentAt:message.sentAt, attachments:parts,
    text: [text.trim(), attachments.length > 4 ? '[Solo se pueden leer los primeros cuatro archivos de este mensaje.]' : '', message.unsupported ? '[Contenido no compatible: pide otra versión.]' : ''].filter(Boolean).join('\n'),
    eventKey: sha('zernio-event', payload.id),
    messageKey: sha('zernio-whatsapp', config.accountId, message.platformMessageId)
  };
}

function leerCrudo(req, timeoutMs) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    const onData = (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) return finish(413);
      chunks.push(chunk);
    };
    const onEnd = () => finish();
    const onError = () => finish(400);
    const timer = setTimeout(() => finish(408), timeoutMs);
    function finish(status) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      req.removeListener('data', onData);
      req.removeListener('end', onEnd);
      req.removeListener('close', onError);
      if (status) {
        req.pause();
        reject(status);
      } else {
        resolve(Buffer.concat(chunks, size));
      }
    }
    req.on('data', onData).once('end', onEnd).once('error', onError).once('close', onError);
  });
}

function responder(res, status, close = false) {
  if (close) res.setHeader('Connection', 'close');
  res.writeHead(status).end();
}

function crearPuente(config, { fetchImpl = fetch, now = Date.now, report = () => {}, bodyTimeoutMs = 4000,
  modelTimeoutMs, sendTimeoutMs, cola, preparar, intervalMs } = {}) {
  if (!config) throw new Error('disabled');
  const chat = crearChat(config, fetchImpl, modelTimeoutMs);
  const registro = cola ? null : abrirRegistro(config.stateDir);
  const chatAudio = cola ? crearChat({...config, modelo:'glm-zai-flash', sinFallback:true}, fetchImpl, modelTimeoutMs) : null;
  const omni=cola ? require('../omni/client.cjs').createOmniClient(process.env,fetchImpl) : null;
  const detener = cola ? require('./lotes.cjs').iniciarConsumo({cola,config,chat,chatAudio,preparar,intervalMs,report,omni,
    send:(evt,text)=>enviarTexto(config,fetchImpl,evt,text,sendTimeoutMs)}) : null;
  let trabajo;
  const server = createServer({ headersTimeout: 5000, requestTimeout: 8000, connectionsCheckingInterval: 1000,
    keepAliveTimeout: 2000, maxHeaderSize: 8192 }, async (req, res) => {
    try {
      if (req.url !== WEBHOOK_PATH) return responder(res, 404, true);
      if (req.method !== 'POST') return responder(res, 405, true);
      if (!/^application\/json\s*(?:;|$)/i.test(req.headers['content-type'] ?? '') ||
          ![undefined, 'identity'].includes(req.headers['content-encoding'])) return responder(res, 415, true);
      if (Number(req.headers['content-length']) > MAX_BODY) return responder(res, 413, true);
      let raw;
      try { raw = await leerCrudo(req, bodyTimeoutMs); }
      catch (status) { return responder(res, status, true); }
      if (!verificarFirmaZernio(req.headers, raw, config.webhookSecret)) return responder(res, 401);
      let payload;
      try { payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)); }
      catch { return responder(res, 400); }
      // These headers aren't in the HMAC. Verify consistency and dedupe on the signed payload.
      if (!isId(payload?.id) || payload.id !== extraerEventoId(req.headers) ||
          !isId(payload.event) || payload.event !== req.headers['x-zernio-event']) return responder(res, 400);
      const evento = eventoPermitido(payload, config, now(), Boolean(cola));
      if (!evento) return responder(res, 204);
      if (cola) {
        await cola.enqueue(evento);
        return responder(res,204);
      }
      if (trabajo) return responder(res, registro.has(evento) ? 204 : 429);
      if (!registro.claim(evento)) return responder(res, 204);
      // ACK after a durable claim, before calling either service. No automatic retry at any stage.
      responder(res, 204);
      trabajo = Promise.resolve().then(async () => {
        let texto;
        try { texto = await chat(evento.text); }
        catch { return report('model_failed'); }
        try { await enviarTexto(config, fetchImpl, evento, texto, sendTimeoutMs); }
        catch { return report('send_unconfirmed'); }
        report('sent');
      }).finally(() => { trabajo = undefined; });
    } catch {
      if (!res.headersSent) responder(res, 503, true);
      report('webhook_failed');
    }
  });
  server.maxConnections = 16;
  return {
    server,
    async close() {
      await new Promise((resolve) => server.close(resolve));
      await trabajo;
      if (detener) await detener();
      if (cola) await cola.close();
      registro?.close();
    }
  };
}

async function main() {
  let puente;
  try {
    const config = cargarConfig(process.env);
    if (!config) {
      console.error('whatsapp: disabled');
    } else {
      const url = process.env.WHATSAPP_REDIS_URL, socketPath = process.env.WHATSAPP_REDIS_SOCKET;
      if (Boolean(url) === Boolean(socketPath)) throw new Error('redis_config');
      if (url && !/^redis:\/\//.test(url)) throw new Error('redis_protocol');
      const { prepararAdjuntos } = require('./adjuntos.cjs');
      const cola = await require('./cola-redis.cjs').crearCola(socketPath ? {socketPath} : {url});
      puente = crearPuente(config, { cola, preparar:prepararAdjuntos, report: (code) => console.error(`whatsapp: ${code}`) });
      puente.server.once('error', () => {
        console.error('whatsapp: listen_failed');
        process.exitCode = 1;
      });
      puente.server.listen(config.port, '127.0.0.1', () => console.error('whatsapp: listening (loopback)'));
      let stopping = false;
      const stop = async () => {
        if (stopping) return;
        stopping = true;
        try { await puente.close(); }
        catch { console.error('whatsapp: shutdown_failed'); process.exitCode = 1; }
      };
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
    }
  } catch {
    console.error('whatsapp: startup_failed (check environment and private state directory)');
    process.exitCode = 1;
  }
}

if (require.main === module) void main();
module.exports = { cargarConfig, crearPuente, WEBHOOK_PATH, MAX_BODY };
