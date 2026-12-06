'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const { test } = require('node:test');
const { installContactForm } = require('../integrations/callback/install-contact-form.cjs');
const { createCallbackServer } = require('../integrations/callback/server.cjs');

const origin = 'https://al3.voxtilabs.cl';
const requestId = '2514eb4b-c926-4470-8a13-efa193886b20';
const valid = { phone: '+56 9 1234 5678', topic: 'lectura', authorized: true, requestId };

async function start(t, provider) {
  const requests = [];
  const server = createCallbackServer({
    origin, voxiaOrigin: 'http://127.0.0.1:8093', agentId: 'a'.repeat(32), token: 'b'.repeat(32),
    async upstream(url, options) {
      requests.push({ url: String(url), ...options, body: JSON.parse(options.body) });
      return provider ? provider() : new Response(JSON.stringify({ id: 'c'.repeat(32), status: 'scheduled' }), { status: 202 });
    },
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/api/contacto/llamada`;
  function send(body, headers = {}) {
    return fetch(url, { method: 'POST', headers: { origin, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  }
  return { requests, send, url };
}

test('el formulario solicita a Voxia una llamada autorizada con el destino normalizado e idempotencia', async (t) => {
  const app = await start(t);
  const response = await app.send(valid);
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { status: 'accepted', reference: 'c'.repeat(32) });
  assert.equal(app.requests.length, 1);
  const request = app.requests[0];
  assert.equal(request.url, `http://127.0.0.1:8093/api/v1/agents/${'a'.repeat(32)}/calls`);
  assert.equal(request.headers.Authorization, `Bearer ${'b'.repeat(32)}`);
  assert.equal(request.headers['Idempotency-Key'], `alcubico-web-${requestId}`);
  assert.deepEqual(request.body, {
    phone_number: '+56912345678', name: 'Cliente', contact_authorized: true,
    lead_context: 'Solicitó una llamada sobre la lectura de su medidor en el sitio de ALcubico.',
  });
});

test('la conexión requiere una URL de Voxia en el host local', () => {
  const setup = { origin, agentId: 'a'.repeat(32), token: 'b'.repeat(32) };
  assert.throws(() => createCallbackServer(setup));
  assert.throws(() => createCallbackServer({ ...setup, voxiaOrigin: 'https://voxia.voxtilabs.cl' }));
  assert.throws(() => createCallbackServer({ ...setup, voxiaOrigin: 'http://127.0.0.1:8093/otra-ruta' }));
});

test('el servidor rechaza solicitudes sin autorización, de otros sitios o con datos libres', async (t) => {
  const app = await start(t);
  assert.equal((await app.send({ ...valid, authorized: false })).status, 400);
  assert.equal((await app.send({ ...valid, phone: '+54 9 1234 5678' })).status, 400);
  assert.equal((await app.send({ ...valid, topic: 'mensaje libre' })).status, 400);
  assert.equal((await app.send({ ...valid, agent: 'externo' })).status, 400);
  assert.equal((await app.send(valid, { origin: 'https://example.test' })).status, 403);
  assert.equal((await app.send(valid, { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await app.send({ ...valid, phone: '9'.repeat(2200) })).status, 413);
  assert.equal((await fetch(app.url)).status, 405);
  assert.equal(app.requests.length, 0);
});

test('los mensajes internos de Voxia quedan en el servidor y una llamada no aceptada no se muestra como enviada', async (t) => {
  const app = await start(t, () => new Response('{"detail":"credencial interna"}', { status: 401 }));
  const response = await app.send(valid);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: 'unavailable' });
});

test('un rechazo por límites conserva un estado recuperable y no expone el body de Voxia', async (t) => {
  const app = await start(t, () => new Response('{"detail":"cuota interna"}', { status: 429 }));
  const response = await app.send(valid);
  assert.equal(response.status, 429);
  assert.deepEqual(await response.json(), { error: 'rate_limited' });
});

test('un reintento de una solicitud fallida no se muestra como aceptado', async (t) => {
  const app = await start(t, () => new Response(JSON.stringify({ id: 'c'.repeat(32), status: 'failed' }), { status: 202 }));
  const response = await app.send(valid);
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: 'not_scheduled' });
});

test('el instalador conserva la página y se niega a sustituir un formulario que ya no es maqueta', () => {
  const page = `<head><title>Contacto</title></head><details open>
  <div class="callback-body" role="group" aria-labelledby="callback-title" aria-describedby="callback-preview"><p>No se guardan datos ni se realizan llamadas.</p></div></details><footer>ALcubico</footer>`;
  const rendered = installContactForm(page);
  assert.match(rendered, /<title>Contacto<\/title>/);
  assert.match(rendered, /src="contacto-llamada\.js"/);
  assert.match(rendered, /action="\/demo-alcubico\/api\/contacto\/llamada"/);
  assert.match(rendered, /name="authorized" required/);
  assert.match(rendered, /<footer>ALcubico<\/footer>/);
  assert.throws(() => installContactForm(rendered));
});
