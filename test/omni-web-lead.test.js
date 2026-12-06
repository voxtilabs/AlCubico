'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeOmniRoutes } = require('../integrations/omni/routes.cjs');
const { crearStore } = require('../integrations/omni/store.cjs');

const UUID = '11111111-2222-4333-8444-555555555555';
const env = {
  ALCUBICO_OMNI_ENABLED: '1', OMNI_VOXIA_TOKEN: 'V'.repeat(32), OMNI_WHATSAPP_TOKEN: 'W'.repeat(32),
  OMNI_WEB_TOKEN: 'N'.repeat(32), SIP_VOXIA_TENANT: 'tenant', SIP_VOXIA_AGENT: 'agent',
};

test('rutas web: token propio, caso por pedido y enlace sin reasignar', async () => {
  const calls = [];
  let caseResult = null;
  let bindResult = null;
  const store = () => ({
    webCase: async e => { calls.push(['case', e]); return caseResult; },
    webBind: async e => { calls.push(['bind', e]); return bindResult; },
  });
  const route = makeOmniRoutes({ env, readBody: r => r.body, send: (res, status, data) => Object.assign(res, { status, data }), storeFactory: store });
  const call = async (path, token, body) => { const res = {}; await route({ method: 'POST', headers: { authorization: 'Bearer ' + token }, body }, res, path); return res; };
  const req = { requestId: '2514eb4b-c926-4470-8a13-efa193886b20', topic: 'lectura' };
  // own token: neither the Voxia nor the WhatsApp credential works
  assert.equal((await call('/api/omni/web/case', env.OMNI_VOXIA_TOKEN, req)).status, 401);
  assert.equal((await call('/api/omni/web/case', env.OMNI_WHATSAPP_TOKEN, req)).status, 401);
  assert.equal((await call('/api/omni/web/bind', env.OMNI_WHATSAPP_TOKEN, { caseId: 'C-900000-123456', callId: UUID })).status, 401);
  assert.equal(calls.length, 0);
  // validation
  assert.equal((await call('/api/omni/web/case', env.OMNI_WEB_TOKEN, { ...req, requestId: 'no-uuid' })).status, 400);
  assert.equal((await call('/api/omni/web/case', env.OMNI_WEB_TOKEN, { ...req, topic: 'Texto libre' })).status, 400);
  assert.equal((await call('/api/omni/web/case', env.OMNI_WEB_TOKEN, { requestId: req.requestId })).status, 400);
  assert.equal((await call('/api/omni/web/bind', env.OMNI_WEB_TOKEN, { caseId: 'C-202612-000001', callId: UUID })).status, 400);
  assert.equal((await call('/api/omni/web/bind', env.OMNI_WEB_TOKEN, { caseId: 'C-900000-123456', callId: 'req-1' })).status, 400);
  assert.equal(calls.length, 0);
  // a distinct token is required
  const clash = makeOmniRoutes({ env: { ...env, OMNI_WEB_TOKEN: env.OMNI_WHATSAPP_TOKEN }, readBody: r => r.body, send: (res, status, data) => Object.assign(res, { status, data }), storeFactory: store });
  const resClash = {}; await clash({ method: 'POST', headers: { authorization: 'Bearer ' + env.OMNI_WHATSAPP_TOKEN }, body: req }, resClash, '/api/omni/web/case');
  assert.equal(resClash.status, 503);
  // SIP env is required to bind
  const nosip = makeOmniRoutes({ env: { ...env, SIP_VOXIA_TENANT: '', SIP_VOXIA_AGENT: '' }, readBody: r => r.body, send: (res, status, data) => Object.assign(res, { status, data }), storeFactory: store });
  const resSip = {}; await nosip({ method: 'POST', headers: { authorization: 'Bearer ' + env.OMNI_WEB_TOKEN }, body: { caseId: 'C-900000-123456', callId: UUID } }, resSip, '/api/omni/web/bind');
  assert.equal(resSip.status, 503);
  // case: fresh per request
  caseResult = null; assert.equal((await call('/api/omni/web/case', env.OMNI_WEB_TOKEN, req)).status, 503);
  caseResult = { caseId: 'C-900000-123456', accountId: 'WX-900001' };
  assert.deepEqual((await call('/api/omni/web/case', env.OMNI_WEB_TOKEN, req)).data, caseResult);
  assert.deepEqual(calls.at(-1), ['case', { requestId: req.requestId, topic: 'lectura' }]);
  // bind: only web cases, never reassigned
  bindResult = null; assert.equal((await call('/api/omni/web/bind', env.OMNI_WEB_TOKEN, { caseId: 'C-900000-123456', callId: UUID })).status, 404);
  bindResult = { case: false, bound: false }; assert.equal((await call('/api/omni/web/bind', env.OMNI_WEB_TOKEN, { caseId: 'C-900000-123456', callId: UUID })).status, 404);
  bindResult = { case: true, bound: false }; assert.deepEqual((await call('/api/omni/web/bind', env.OMNI_WEB_TOKEN, { caseId: 'C-900000-123456', callId: UUID })).data, { error: 'call_already_bound' });
  bindResult = { case: true, bound: true };
  assert.deepEqual((await call('/api/omni/web/bind', env.OMNI_WEB_TOKEN, { caseId: 'C-900000-123456', callId: UUID })).data, { bound: true, caseId: 'C-900000-123456' });
  assert.deepEqual(calls.at(-1), ['bind', { caseId: 'C-900000-123456', callId: UUID, tenant: 'tenant', agent: 'agent' }]);
});

test('store web: ids deterministas y validación antes de SQL', async () => {
  const seen = [];
  const store = crearStore({ query: async s => { seen.push(s); throw new Error('boom'); } });
  assert.equal(await store.webCase({ requestId: 'x', topic: 'lectura' }), null);
  assert.equal(await store.webCase({ requestId: '2514eb4b-c926-4470-8a13-efa193886b20' }), null);
  assert.equal(await store.webBind({ caseId: 'C-202612-000001', callId: UUID, tenant: 't', agent: 'g' }), null);
  assert.equal(await store.webBind({ caseId: 'C-900000-123456', callId: UUID, tenant: 't' }), null);
  assert.equal(seen.length, 0);
  await assert.rejects(store.webCase({ requestId: '2514eb4b-c926-4470-8a13-efa193886b20', topic: 'boleta' }));
  assert.equal(seen.length, 1);
  assert.match(seen[0], /Contacto web \(no verificado\)/);
  assert.match(seen[0], /ON CONFLICT \(account_id\) DO NOTHING/);
  await assert.rejects(store.webCase({ requestId: '2514EB4B-C926-4470-8A13-EFA193886B20', topic: 'boleta' }));
  assert.equal(seen.length, 2);
  await assert.rejects(store.webBind({ caseId: 'C-900000-123456', callId: UUID, tenant: 't', agent: 'g' }));
  assert.equal(seen.length, 3);
  assert.match(seen[2], /ON CONFLICT \(source_tenant, source_call\) DO NOTHING/);
  // same requestId (any casing) derives the same case id
  const inputOf = (script) => JSON.parse(Buffer.from(script.match(/FROM STDIN;\n([A-Za-z0-9+/=]+)\n\\\./)[1], 'base64').toString('utf8'));
  assert.match(inputOf(seen[0]).caseId, /^C-900000-[0-9]{6}$/);
  assert.equal(inputOf(seen[0]).caseId, inputOf(seen[1]).caseId);
  assert.equal(inputOf(seen[0]).subjectKey, 'web-' + inputOf(seen[0]).caseId.slice(-6));
  assert.equal(inputOf(seen[0]).subject, 'Solicitud de llamada web · boleta');
});
