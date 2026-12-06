'use strict';

const { readFileSync } = require('node:fs');
const { createServer } = require('node:http');
const { join } = require('node:path');

const maxBodySize = 1024;
const topics = Object.freeze({
  boleta: 'su boleta o factura',
  lectura: 'la lectura de su medidor',
  requerimiento: 'un requerimiento de servicio',
});
const expectedFields = new Set(['phone', 'topic', 'authorized', 'requestId']);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const failedStatuses = new Set(['failed', 'expired', 'unknown', 'cancelled']);

function send(res, status, payload, headers = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(JSON.stringify(payload));
}

async function readJson(req) {
  if (Number(req.headers['content-length']) > maxBodySize) return { status: 413, error: 'body_too_large' };
  let bytes = 0;
  const chunks = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > maxBodySize) return { status: 413, error: 'body_too_large' };
    chunks.push(chunk);
  }
  try {
    return { body: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
  } catch {
    return { status: 400, error: 'invalid_request' };
  }
}

function callbackPayload(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
    Object.keys(body).some((key) => !expectedFields.has(key)) ||
    body.authorized !== true || typeof body.phone !== 'string' || body.phone.length > 32 ||
    typeof body.topic !== 'string' || !Object.hasOwn(topics, body.topic) ||
    typeof body.requestId !== 'string' || !uuid.test(body.requestId)) return;
  const phone = body.phone.trim().replace(/[ .()\u00a0-]/g, '');
  if (!/^(?:\+?56)?[2-9][0-9]{8}$/.test(phone)) return;
  return {
    phone_number: `+56${phone.slice(-9)}`,
    name: 'Cliente',
    contact_authorized: true,
    lead_context: `Solicitó una llamada sobre ${topics[body.topic]} en el sitio de ALcubico.`,
  };
}

function createCallbackServer({ origin, voxiaOrigin, agentId, token, upstream = fetch }) {
  if (origin !== 'https://al3.voxtilabs.cl' || !/^[0-9a-f]{32}$/.test(agentId) ||
    typeof token !== 'string' || token.length < 32 || token.length > 200) {
    throw new Error('Configuración del formulario de llamadas incompleta');
  }
  const voxia = new URL(voxiaOrigin);
  if ((voxia.protocol !== 'http:' && voxia.protocol !== 'https:') ||
    !['127.0.0.1', '[::1]', 'localhost', '10.10.20.121'].includes(voxia.hostname) ||
    voxia.username || voxia.password || voxia.pathname !== '/' || voxia.search || voxia.hash) {
    throw new Error('La URL de Voxia debe apuntar al servicio local o a su proxy privado');
  }
  const endpoint = new URL(`/api/v1/agents/${agentId}/calls`, voxia);
  return createServer(async (req, res) => {
    if (req.url !== '/api/contacto/llamada') return send(res, 404, { error: 'not_found' });
    if (req.method !== 'POST') return send(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
    if (req.headers.origin !== origin) return send(res, 403, { error: 'invalid_origin' });
    if (req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
      return send(res, 415, { error: 'unsupported_media_type' });
    }
    try {
      const request = await readJson(req);
      if (request.error) return send(res, request.status, { error: request.error });
      const payload = callbackPayload(request.body);
      if (!payload) return send(res, 400, { error: 'invalid_request' });

      const result = await upstream(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': `alcubico-web-${request.body.requestId.toLowerCase()}`,
        },
        body: JSON.stringify(payload),
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      });
      if (result.status !== 202) {
        await result.body?.cancel();
        if (result.status === 429) return send(res, 429, { error: 'rate_limited' });
        if (result.status === 409) return send(res, 409, { error: 'idempotency_conflict' });
        return send(res, 503, { error: 'unavailable' });
      }
      const receipt = await result.json();
      if (!receipt || typeof receipt.id !== 'string' || !/^[0-9a-f]{32}$/.test(receipt.id) || typeof receipt.status !== 'string') {
        return send(res, 503, { error: 'unavailable' });
      }
      if (failedStatuses.has(receipt.status)) return send(res, 409, { error: 'not_scheduled' });
      return send(res, 202, { status: 'accepted', reference: receipt.id });
    } catch {
      return send(res, 503, { error: 'unavailable' });
    }
  });
}

if (require.main === module) {
  const token = readFileSync(join(process.env.CREDENTIALS_DIRECTORY || '/run/credentials/alcubico-callback.service', 'voxia-bearer'), 'utf8').trim();
  const port = Number(process.env.ALCUBICO_CALLBACK_PORT || 3102);
  createCallbackServer({ origin: 'https://al3.voxtilabs.cl', voxiaOrigin: process.env.VOXIA_CALLBACK_ORIGIN,
    agentId: process.env.VOXIA_CALLBACK_AGENT_ID, token })
    .listen(port, '127.0.0.1');
}

module.exports = { createCallbackServer };
