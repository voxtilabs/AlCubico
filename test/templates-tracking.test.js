'use strict';

const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { createHmac, randomBytes, randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { Readable } = require('node:stream');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');
const { makeTemplateRoutes } = require('../integrations/templates/routes.cjs');
const { makeTemplateStore } = require('../integrations/templates/store.cjs');

const account = 'test-provider-account';
const secret = randomBytes(32).toString('hex');
const token = randomBytes(32).toString('hex');
const caseA = { caseId: 'C-000001-000001', accountId: 'WX-000001' };
const caseB = { caseId: 'C-000002-000001', accountId: 'WX-000002' };
const at = (sec) => `2026-01-01T00:00:${String(sec).padStart(2, '0')}Z`;
const event = (name, extra = {}) => ({
  id: `test-event-${name}`, event: `message.${name}`, timestamp: at(50), statusAt: at(20),
  account: { accountId: account, id: account, platform: 'whatsapp' },
  message: { id: 'internal-message', platformMessageId: 'wamid.Synthetic=', platform: 'whatsapp',
    direction: 'outgoing', conversationId: 'test-conversation', sentAt: at(10), text: 'texto sintético no persistido' },
  ...extra,
});
const config = { ALCUBICO_TEMPLATES_ENABLED: '1', TEMPLATES_ZERNIO_ACCOUNT_ID: account,
  TEMPLATES_ZERNIO_WEBHOOK_SECRET: secret, TEMPLATES_INGEST_TOKEN: token };
const webhook = '/api/templates/zernio/webhook';
const attempts = '/api/templates/attempts';
const deliveries = `/api/cases/${caseA.caseId}/template-deliveries`;
const signature = (raw) => createHmac('sha256', secret).update(raw).digest('hex');
const makeAttempt = (extra = {}) => ({ ...caseA, attemptId: randomUUID(), zernioAccountId: account,
  kind: 'boleta_mensual', reference: 'BOL-123', attemptedAt: at(1), outcome: 'unknown', ...extra });

function harness(engine, env = config) {
  const route = makeTemplateRoutes({ env, storeFactory: () => engine,
    send: (res, code, body) => Object.assign(res, { code, body }), readBody: async (req) => req.testBody });
  return async function request(path, { method = 'POST', headers = {}, raw = '', body, principal } = {}) {
    const req = Object.assign(Readable.from([Buffer.from(raw)]), { method, headers, testBody: body });
    const res = {};
    const handled = await route(req, res, path, principal);
    return { ...res, handled };
  };
}

function signed(payload, headers = {}) {
  const raw = JSON.stringify(payload, null, 2);
  return { raw, headers: { 'x-zernio-signature': signature(raw), 'x-zernio-event': payload.event,
    'x-zernio-event-id': payload.id, ...headers } };
}

test('el webhook verifica bytes crudos, limita el cuerpo y respeta el contrato documentado', async () => {
  const received = [];
  const request = harness({ applyEvent: async (entry) => { received.push(entry); return { duplicate: false }; } });
  for (const name of ['sent', 'held', 'delivered', 'read', 'failed']) {
    const payload = event(name);
    assert.deepEqual(await request(webhook, signed(payload)), { code: 200, body: { duplicate: false }, handled: true });
    assert.deepEqual(received.at(-1), { eventId: payload.id, accountId: account,
      platformMessageId: payload.message.platformMessageId, status: name, statusAt: name === 'sent' ? at(10) : at(20) });
  }
  const payload = event('delivered');
  assert.equal((await request(webhook, { ...signed(payload), raw: JSON.stringify(payload) })).code, 401);
  assert.equal((await request(webhook, signed(payload, { 'x-zernio-signature': [signature('')] }))).code, 401);
  assert.equal((await request(webhook, signed(payload, { 'x-zernio-event-id': 'other-id' }))).code, 400);
  assert.equal((await request(webhook, signed({ ...payload, account: { ...payload.account, id: 'other-id' } }))).code, 403);
  assert.equal((await request(webhook, signed({ ...payload, account: { id: 'wrong', platform: 'whatsapp' } }))).code, 403);
  assert.equal((await request(webhook, signed({ ...payload, statusAt: undefined }))).code, 400);
  assert.equal((await request(webhook, signed({ ...payload, message: { ...payload.message, platformMessageId: undefined } }))).code, 400);
  assert.equal((await request(webhook, signed({ ...payload, statusAt: '2026-02-31T00:00:00Z' }))).code, 400);
  for (const ignore of [event('status'), event('played'), event('received'), { ...payload, event: 'whatsapp.template.status_updated' },
    { ...payload, test: true }, { ...payload, message: { ...payload.message, direction: 'incoming' } },
    { ...payload, message: { ...payload.message, platform: 'facebook' } }]) {
    assert.deepEqual((await request(webhook, signed(ignore))).body, { ignored: true });
  }
  const raw = 'a'.repeat(129 * 1024);
  assert.equal((await request(webhook, { raw, headers: { 'x-zernio-signature': signature(raw) } })).code, 413);
  assert.equal(received.length, 5);
  const older = { ...payload, account: { id: account, platform: 'whatsapp' }, message: { ...payload.message, platform: undefined } };
  assert.equal((await request(webhook, signed(older))).code, 200);
  assert.equal(received.length, 6);
});

test('rutas inyectables: sesión admin, productor autenticado y fallas explícitas', async () => {
  const input = makeAttempt();
  const engine = {
    listByCase: async (scope) => {
      assert.deepEqual(scope, { caseId: caseA.caseId, accountId: null });
      return { attempts: [{ ...input, status: 'accepted', statusAt: at(2) }] };
    },
    recordAttempt: async (row) => { assert.deepEqual(row, input); return { attemptId: row.attemptId, outcome: row.outcome }; },
    applyEvent: async () => { throw new Error('detalle que no sale por HTTP'); },
  };
  const request = harness(engine);
  assert.equal((await request('/api/other')).handled, false);
  assert.equal((await request(deliveries, { method: 'GET' })).code, 401);
  assert.equal((await request(deliveries, { method: 'GET', principal: { role: 'client', accountId: caseA.accountId } })).code, 403);
  const admin = { method: 'GET', principal: { role: 'admin', accountId: null } };
  assert.deepEqual((await request(deliveries, admin)).body, { enabled: true, deliveries: [{ id: input.attemptId,
    kind: 'bill', status: 'accepted', occurredAt: at(2), attemptedAt: at(1), reference: 'BOL-123' }] });
  const disabled = harness(null, {});
  assert.deepEqual((await disabled(deliveries, admin)).body, { enabled: false, deliveries: [] });
  assert.equal((await disabled(attempts, { body: input })).code, 404);
  assert.equal((await request(attempts, { body: input })).code, 401);
  assert.deepEqual((await request(attempts, { body: input, headers: { authorization: `Bearer ${token}` } })).body,
    { attemptId: input.attemptId, outcome: 'unknown' });
  assert.deepEqual(await request(webhook, signed(event('delivered'))), { code: 503, body: { error: 'templates_unavailable' }, handled: true });
  assert.equal((await harness(engine, { ...config, TEMPLATES_INGEST_TOKEN: secret })(webhook, signed(event('read')))).code, 503);
});

test('validacion del store rechaza ámbitos, fechas, referencias privadas y estados inventados antes de SQL', async () => {
  const store = makeTemplateStore({ zernioAccountId: account, query: () => assert.fail('no se debía consultar') });
  for (const invalid of [{ accountId: undefined }, { zernioAccountId: 'otro' }, { reference: 'REQ-123' },
    { reference: '+56912345678' }, { reference: '12.345.678-9' }, { attemptedAt: '2026-02-31T00:00:00Z' },
    { outcome: 'accepted' }, { outcome: 'delivered' }, { attemptId: 'otro' }, { platformMessageId: 'wamid.synthetic=' }]) {
    await assert.rejects(store.recordAttempt(makeAttempt(invalid)), /invalid_attempt|invalid_scope/);
  }
  await assert.rejects(store.listByCase({ caseId: caseA.caseId }), /invalid_scope/);
  await assert.rejects(store.applyEvent({ accountId: 'otro' }), /invalid_scope/);
  await assert.rejects(store.applyEvent({ accountId: account, eventId: 'test', platformMessageId: 'internal-message',
    status: 'delivered', statusAt: at(2) }), /invalid_event/);
});

const exec = promisify(execFile);
const readSql = (file) => readFileSync(join(__dirname, '..', file), 'utf8');

test('PostgreSQL 16 aislado: estados reales, eventos tempranos, dedupe y aislamiento', {
  skip: process.env.TEMPLATES_TEST_POSTGRES !== '1', timeout: 60000,
}, async (t) => {
  const container = `waterx-templates-test-${randomUUID()}`;
  await exec('docker', ['run', '-d', '--rm', '--pull=never', '--name', container, '--network', 'none', '--log-driver', 'none',
    '--tmpfs', '/var/lib/postgresql/data', '-e', 'POSTGRES_DB=templates_test', '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', 'postgres:16-alpine']);
  t.after(() => exec('docker', ['rm', '-f', container], { timeout: 15000 }));
  for (let attempt = 0; ; attempt++) {
    try {
      await exec('docker', ['exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', '-d', 'templates_test'], { timeout: 3000 });
      break;
    } catch {
      assert.ok(attempt < 39, 'PostgreSQL aislado no inicio');
      await delay(250);
    }
  }
  const psql = (sql) => new Promise((resolve, reject) => {
    const child = execFile('docker', ['exec', '-i', container, 'psql', '-AtX', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres',
      '-d', 'templates_test'], { timeout: 15000 }, (err, out) => err ? reject(err) : resolve(out));
    child.stdin.on('error', () => {});
    child.stdin.end(sql);
  });
  await psql(readSql('db/schema.sql'));
  await psql(readSql('integrations/templates/schema.sql'));
  await psql(readSql('integrations/templates/schema.sql'));
  await psql(`INSERT INTO accounts (account_id, name, address, meter) VALUES
    ('${caseA.accountId}', 'A', 'A', 'A'), ('${caseB.accountId}', 'B', 'B', 'B');
  INSERT INTO cases (case_id, account_id, subject, subject_key) VALUES
    ('${caseA.caseId}', '${caseA.accountId}', 'A', 'A'), ('${caseB.caseId}', '${caseB.accountId}', 'B', 'B');`);
  const store = makeTemplateStore({ zernioAccountId: account, query: psql });
  const request = harness(store);
  assert.deepEqual(await store.listByCase(caseA), { attempts: [] });
  assert.equal(await store.listByCase({ ...caseA, accountId: caseB.accountId }), null);
  await assert.rejects(store.recordAttempt(makeAttempt({ accountId: caseB.accountId })), /not_found/);
  const bill = makeAttempt();
  const acceptBill = { ...bill, outcome: 'accepted', platformMessageId: 'wamid.Synthetic=' };
  await store.recordAttempt(bill);
  const billStatus = async () => (await store.listByCase(caseA)).attempts.find((row) => row.attemptId === bill.attemptId);
  assert.equal((await billStatus()).status, 'unknown');
  assert.equal((await request(webhook, signed(event('held')))).code, 200); // webhook before sender persists its acceptance
  assert.equal((await billStatus()).status, 'unknown');
  await store.recordAttempt(acceptBill);
  assert.equal((await billStatus()).status, 'held');
  assert.equal((await store.recordAttempt(bill)).outcome, 'accepted'); // late retry cannot undo acceptance
  await assert.rejects(store.recordAttempt({ ...acceptBill, caseId: caseB.caseId, accountId: caseB.accountId }), /attempt_conflict/);
  await assert.rejects(store.recordAttempt({ ...acceptBill, attemptId: randomUUID() }), /attempt_conflict/);
  await request(webhook, signed(event('sent')));
  assert.equal((await billStatus()).status, 'sent');
  await request(webhook, signed(event('failed')));
  assert.equal((await billStatus()).status, 'failed');
  const a = signed(event('delivered', { statusAt: at(21) }));
  assert.deepEqual((await Promise.all([request(webhook, a), request(webhook, a)])).map(x => x.body.duplicate).sort(), [false, true]);
  assert.equal((await billStatus()).status, 'delivered');
  await request(webhook, signed(event('read', { statusAt: at(22) })));
  await request(webhook, signed(event('failed', { id: 'test-late-failure', statusAt: at(23) })));
  assert.equal((await billStatus()).status, 'read');
  assert.equal(Date.parse((await billStatus()).statusAt), Date.parse(at(22)));
  assert.equal((await billStatus()).reference, 'BOL-123');

  const other = makeAttempt({ ...caseB, kind: 'requerimiento_llamada', reference: null, outcome: 'accepted', platformMessageId: 'wamid.Other=' });
  await store.recordAttempt(other);
  const otherRead = (await store.listByCase(caseB)).attempts[0];
  assert.equal(otherRead.status, 'accepted');
  assert.equal(otherRead.reference, null);
  await store.recordAttempt(other);
  assert.deepEqual((await store.listByCase(caseB)).attempts[0], otherRead);
  await store.recordAttempt(makeAttempt({ reference: 'BOL-124', outcome: 'rejected' }));
  assert.equal((await store.listByCase(caseA)).attempts.find((row) => row.reference === 'BOL-124').status, 'rejected');
  const persisted = await psql('SELECT * FROM template_zernio_events; SELECT * FROM template_attempts;');
  assert.doesNotMatch(persisted, /texto|wamid|test-conversation|test-late-failure/);
  assert.equal((await psql('SELECT count(*) FROM template_zernio_events;')).trim(), '6');
});
