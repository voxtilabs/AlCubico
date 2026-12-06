'use strict';

const { createHash, createHmac, timingSafeEqual } = require('node:crypto');
const { CASE, ZERNIO_ACCOUNT, EVENT_ID, WAMID, valid, validTime, makeTemplateStore } = require('./store.cjs');

const DELIVERY_PATH = /^\/api\/cases\/(C-[0-9]{6}-[0-9]{6})\/template-deliveries$/;
const WEBHOOK_PATH = '/api/templates/zernio/webhook';
const ATTEMPTS_PATH = '/api/templates/attempts';
const MAX_RAW = 128 * 1024; // Zernio truncates webhook JSON above about 125 KB.
const EVENTS = new Map([
  ['message.held', 'held'], ['message.sent', 'sent'], ['message.failed', 'failed'],
  ['message.delivered', 'delivered'], ['message.read', 'read'],
]);
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const configuredSecret = (value) => typeof value === 'string' && value.length >= 32 && value === value.trim();
const digest = (text) => createHash('sha256').update(text).digest();
const headers = (req, name) => {
  const distinct = req.headersDistinct?.[name];
  return distinct ? (distinct.length === 1 ? distinct[0] : null) : req.headers?.[name];
};
const signatureFormat = (str) => valid(/^[0-9a-f]{64}$/, str);

function readRaw(req) {
  return new Promise((resolve, reject) => {
    if (req.readableEnded || req.destroyed) return reject({ statusCode: 400 });
    let size = 0;
    const chunks = [];
    const onError = () => reject({ statusCode: 400 });
    const onData = (chunk) => {
      if (!Buffer.isBuffer(chunk) || chunk.length > MAX_RAW - size) {
        req.off('data', onData);
        chunks.length = 0;
        reject({ statusCode: Buffer.isBuffer(chunk) ? 413 : 400 });
        return;
      }
      size += chunk.length;
      chunks.push(chunk);
    };
    req.on('data', onData);
    req.once('error', onError);
    req.once('close', onError);
    req.once('end', () => resolve(Buffer.concat(chunks, size)));
  });
}

function makeTemplateRoutes({ env, query, readBody, send, storeFactory = makeTemplateStore }) {
  const enabled = env.ALCUBICO_TEMPLATES_ENABLED === '1';
  const accountId = env.TEMPLATES_ZERNIO_ACCOUNT_ID;
  const secret = env.TEMPLATES_ZERNIO_WEBHOOK_SECRET;
  const token = env.TEMPLATES_INGEST_TOKEN;
  const store = enabled && valid(ZERNIO_ACCOUNT, accountId) ? storeFactory({ query, zernioAccountId: accountId }) : null;

  return async function route(req, res, pathname, principal) {
    const webhook = pathname === WEBHOOK_PATH;
    const attempt = pathname === ATTEMPTS_PATH;
    const delivery = DELIVERY_PATH.exec(pathname);
    if (!webhook && !attempt && !delivery) return false;
    const answer = (status, data) => { send(res, status, data); return true; };
    const error = (status, code) => answer(status, { error: code });
    try {
      if (delivery) {
        if (req.method !== 'GET' || !valid(CASE, delivery[1])) return error(404, 'not_found');
        if (!principal) return error(401, 'unauthorized');
        if (principal.role !== 'admin') return error(403, 'forbidden');
        if (!enabled) return answer(200, { enabled: false, deliveries: [] });
        if (!store) return error(503, 'not_configured');
        const found = await store.listByCase({ caseId: delivery[1], accountId: null });
        if (!found) return error(404, 'not_found');
        return answer(200, { enabled: true, deliveries: found.attempts.map((row) => ({
          id: row.attemptId, kind: row.kind === 'boleta_mensual' ? 'bill' : 'request', status: row.status,
          occurredAt: row.statusAt, attemptedAt: row.attemptedAt, reference: row.reference,
        })) });
      }

      if (!enabled || req.method !== 'POST') return error(404, 'not_found');
      if (attempt) {
        if (!store || !configuredSecret(token) || token === secret) return error(503, 'not_configured');
        const auth = headers(req, 'authorization');
        if (typeof auth !== 'string' || !timingSafeEqual(digest(auth), digest(`Bearer ${token}`))) return error(401, 'unauthorized');
        const body = await readBody(req);
        if (!isObject(body)) return error(400, 'invalid_attempt');
        return answer(200, await store.recordAttempt(body));
      }

      if (!store || !configuredSecret(secret) || secret === token) return error(503, 'not_configured');
      const signature = headers(req, 'x-zernio-signature');
      if (!signatureFormat(signature)) return error(401, 'invalid_signature');
      const raw = await readRaw(req);
      const expected = createHmac('sha256', secret).update(raw).digest();
      if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) return error(401, 'invalid_signature');
      let payload;
      try { payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)); }
      catch { return error(400, 'invalid_event'); }
      if (!isObject(payload) || typeof payload.event !== 'string' || !valid(EVENT_ID, payload.id)) return error(400, 'invalid_event');
      const eventHeader = headers(req, 'x-zernio-event');
      const idHeader = headers(req, 'x-zernio-event-id');
      if ((eventHeader !== undefined && eventHeader !== payload.event) || (idHeader !== undefined && idHeader !== payload.id)) {
        return error(400, 'invalid_event');
      }
      const status = EVENTS.get(payload.event);
      if (payload.test === true || !status) return answer(200, { ignored: true });
      const { account, message } = payload;
      if (!isObject(account) || !isObject(message)) return error(400, 'invalid_event');
      // accountId is the canonical ID. Older inbox events used account.id.
      const providerAccount = account.accountId ?? account.id;
      if (providerAccount !== accountId || (account.id !== undefined && account.id !== accountId)) return error(403, 'invalid_scope');
      // IAxTi fixtures can omit message.platform; never accept a conflicting platform.
      if ((message.platform ?? account.platform) !== 'whatsapp' ||
          (account.platform !== undefined && account.platform !== 'whatsapp') || message.direction !== 'outgoing') {
        return answer(200, { ignored: true });
      }
      const statusAt = status === 'sent' ? message.sentAt : payload.statusAt;
      if (!valid(WAMID, message.platformMessageId) || !validTime(statusAt)) return error(400, 'invalid_event');
      return answer(200, await store.applyEvent({ eventId: payload.id, accountId: providerAccount,
        platformMessageId: message.platformMessageId, status, statusAt }));
    } catch (err) {
      switch (err?.code) {
        case 'invalid_attempt': case 'invalid_event': return error(400, err.code);
        case 'invalid_scope': return error(403, err.code);
        case 'not_found': return error(404, err.code);
        case 'attempt_conflict': return error(409, err.code);
      }
      if (err?.statusCode === 400) return error(400, 'invalid_body');
      if (err?.statusCode === 413) return error(413, 'body_too_large');
      return error(503, 'templates_unavailable');
    }
  };
}

module.exports = { makeTemplateRoutes };
