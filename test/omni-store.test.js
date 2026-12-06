'use strict';

const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');
const { crearStore } = require('../integrations/omni/store.cjs');

const exec = promisify(execFile);
const caseA = { caseId: 'C-000001-000001', accountId: 'WX-000001' };
const caseB = { caseId: 'C-000002-000001', accountId: 'WX-000002' };
const activeCall = { tenant: 'tenant-a', agent: 'agent-a', callId: 'active-call' };
const first = { sourceAccount: 'wa-a', sourceChat: 'chat', sourceMessage: 'message-1',
  at: '2026-01-01T02:00:02+02:00', text: 'Synthetic: \' " \\ \n\\.\n\\q\nñ 😀' };

function docker(args, input) {
  return new Promise((resolve, reject) => {
    const child = execFile('docker', args, { encoding: 'utf8', timeout: 15000 }, (err, stdout) => {
      if (err) reject(err);
      else resolve(stdout);
    });
    child.stdin.on('error', () => { /* execFile reports command failure. */ });
    child.stdin.end(input);
  });
}

const turn = (channel, actor, text, seconds) => ({
  channel, actor, text, at: `2026-01-01T00:00:${seconds}.000Z`,
});

const readSql = (path) => readFileSync(join(__dirname, '..', path), 'utf8');

test('Omni valida entradas y no expone el texto ni diagnósticos de psql', async () => {
  const scripts = [];
  const store = crearStore({ async query(sql) {
    scripts.push(sql);
    throw new Error(first.text);
  } });
  assert.equal(await store.voiceContext({ ...activeCall, tenant: '' }), null);
  await assert.rejects(store.inbound({ ...first, text: 'NUL\0' }), { name: 'TypeError', message: 'Omni: mensaje no valido.' });
  await assert.rejects(store.inbound({ ...first, at: '2026-01-01' }), { name: 'TypeError', message: 'Omni: fecha invalida.' });
  assert.equal(scripts.length, 0);
  await assert.rejects(store.inbound(first), { message: 'Omni: consulta a PostgreSQL fallida.' });
  assert.equal(scripts.length, 1);
  assert.doesNotMatch(scripts[0], /Synthetic|message-1/);
  assert.match(scripts[0], /COPY .* FROM STDIN/);
});

test('PostgreSQL 16 aislado: contexto omnicanal, ámbitos verificados, dedupe y límites', {
  skip: process.env.OMNI_TEST_POSTGRES !== '1', timeout: 60000,
}, async (t) => {
  const container = `waterx-omni-test-${randomUUID()}`;
  await exec('docker', ['run', '-d', '--rm', '--pull=never', '--name', container, '--network', 'none',
    '--log-driver', 'none', '--tmpfs', '/var/lib/postgresql/data', '-e', 'POSTGRES_DB=omni_test',
    '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', 'postgres:16-alpine'], { timeout: 15000 });
  t.after(() => exec('docker', ['rm', '-f', container], { timeout: 15000 }));
  for (let attempt = 0; ; attempt++) {
    try {
      await exec('docker', ['exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', '-d', 'omni_test'], { timeout: 3000 });
      break;
    } catch {
      assert.ok(attempt < 39, 'PostgreSQL aislado no inicio');
      await delay(250);
    }
  }
  const psql = (input, user = 'postgres') => docker(['exec', '-i', container, 'psql', '-AtX',
    '-v', 'ON_ERROR_STOP=1', '-U', user, '-d', 'omni_test'], input);
  await psql(readSql('db/schema.sql'));
  await psql(readSql('integrations/sip/schema.sql'));
  const schema = readSql('integrations/omni/schema.sql');
  await psql(schema);
  await psql(schema);
  await psql(`INSERT INTO accounts (account_id, name, address, meter) VALUES
    ('${caseA.accountId}', 'A', 'A', 'A'), ('${caseB.accountId}', 'B', 'B', 'B');
  INSERT INTO cases (case_id, account_id, subject, subject_key) VALUES
    ('${caseA.caseId}', '${caseA.accountId}', 'A', 'A'), ('${caseB.caseId}', '${caseB.accountId}', 'B', 'B');
  INSERT INTO case_events (case_id, channel, actor, kind, note) VALUES
    ('${caseA.caseId}', 'internal', 'agent', 'note', 'Private note'),
    ('${caseA.caseId}', 'whatsapp', 'customer', 'message', 'Unverified generic event');
  INSERT INTO omni_wa_bindings (case_id, account_id, zernio_account, zernio_chat, active) VALUES
    ('${caseA.caseId}', '${caseA.accountId}', 'wa-a', 'chat', true),
    ('${caseB.caseId}', '${caseB.accountId}', 'wa-b', 'chat', true),
    ('${caseA.caseId}', '${caseA.accountId}', 'wa-a', 'inactive-chat', false);
  INSERT INTO omni_voice_bindings (source_tenant, source_agent, source_call, case_id, account_id, verified_at) VALUES
    ('tenant-a', 'agent-a', 'active-call', '${caseA.caseId}', '${caseA.accountId}', now()),
    ('tenant-b', 'agent-a', 'active-call', '${caseB.caseId}', '${caseB.accountId}', now());
  INSERT INTO sip_case_calls (case_id, account_id, source_tenant, source_agent, source_call, occurred_at, transcript) VALUES
    ('${caseA.caseId}', '${caseA.accountId}', 'tenant-a', 'agent-a', 'completed-call', '2026-01-01T00:00:00Z',
     '[{"speaker":"customer","offsetSeconds":1,"text":"Voice request"},
       {"speaker":"agent","offsetSeconds":3,"text":"Voice answer"},
       {"speaker":"customer","offsetSeconds":3,"text":"Voice followup"},
       {"speaker":"system","offsetSeconds":4,"text":"Internal SIP turn"},
       {"speaker":"agent","offsetSeconds":"wrong","text":"Malformed SIP turn"}]'),
    ('${caseB.caseId}', '${caseB.accountId}', 'tenant-b', 'agent-a', 'other-call', '2026-01-01T00:00:01Z',
     '[{"speaker":"customer","offsetSeconds":0.123456,"text":"Other case SIP"}]');
  CREATE ROLE omni_runtime LOGIN;
  GRANT SELECT ON omni_wa_bindings, omni_voice_bindings, sip_case_calls TO omni_runtime;
  GRANT SELECT, INSERT ON omni_wa_messages TO omni_runtime;`);
  const value = async (sql) => (await psql(sql)).trim();
  const store = crearStore({ query: (sql) => psql(sql, 'omni_runtime') });

  assert.equal(await value("SELECT count(*) FROM sip_case_calls WHERE source_call = 'active-call';"), '0');
  assert.equal(await store.voiceContext({ ...activeCall, callId: 'completed-call' }), null);
  assert.equal(await store.voiceContext({ ...activeCall, callId: 'unknown' }), null);
  assert.equal(await store.voiceContext({ ...activeCall, tenant: 'unknown' }), null);
  assert.equal(await store.voiceContext({ ...activeCall, agent: "agent-a' OR '1'='1" }), null);
  for (const sourceChat of ['inactive-chat', 'unknown-chat']) {
    assert.equal(await store.inbound({ ...first, sourceChat }), null);
    assert.equal(await store.outbound({ ...first, sourceChat }), false);
  }
  assert.equal(await value('SELECT count(*) FROM omni_wa_messages;'), '0');
  assert.equal(await value('SELECT count(*) FROM omni_wa_bindings;'), '3');

  const other = { ...first, sourceAccount: 'wa-b', text: 'Other case WA' };
  assert.deepEqual(await store.inbound(other), { ...caseB, history: [
    { ...turn('sip', 'customer', 'Other case SIP', '01'), at: '2026-01-01T00:00:01.123456Z' },
    turn('whatsapp', 'customer', other.text, '02'),
  ] });
  const start = { ...caseA, history: [
    turn('sip', 'customer', 'Voice request', '01'), turn('whatsapp', 'customer', first.text, '02'),
    turn('sip', 'agent', 'Voice answer', '03'), turn('sip', 'customer', 'Voice followup', '03'),
  ] };
  const deliveries = await Promise.all([store.inbound(first), store.inbound(first)]);
  assert.deepEqual(deliveries, [start, start]);
  assert.deepEqual(await store.inbound({ ...first, text: 'Replay must not replace body', at: 0 }), start);
  assert.equal(await store.outbound({ ...first, text: 'Replay must not replace actor' }), true);
  const reply = { ...first, sourceMessage: 'reply', at: new Date('2026-01-01T00:00:04Z'), text: 'WA reply' };
  assert.equal(await store.outbound(reply), true);
  assert.equal(await store.outbound({ ...reply, text: 'Replay must not replace reply' }), true);
  assert.equal(await value('SELECT count(*) FROM omni_wa_messages;'), '3');
  assert.deepEqual(await store.voiceContext(activeCall), { ...caseA, history: [
    ...start.history, turn('whatsapp', 'agent', reply.text, '04'),
  ] });
  assert.deepEqual(await store.voiceContext({ ...activeCall, tenant: 'tenant-b' }), await store.inbound(other));

  await assert.rejects(psql(`INSERT INTO omni_wa_bindings (case_id, account_id, zernio_account, zernio_chat)
    VALUES ('${caseA.caseId}', '${caseB.accountId}', 'wa-a', 'bad');`), /omni_wa_bindings_case_fk/);
  await assert.rejects(psql(`INSERT INTO omni_voice_bindings VALUES
    ('tenant-a', 'agent-a', 'bad', '${caseA.caseId}', '${caseB.accountId}', now());`), /omni_voice_bindings_case_fk/);
  await assert.rejects(psql(`UPDATE omni_wa_bindings SET case_id = '${caseB.caseId}', account_id = '${caseB.accountId}'
    WHERE zernio_account = 'wa-a' AND zernio_chat = 'chat';`), /omni_wa_messages_binding_fk/);
  await assert.rejects(psql(`INSERT INTO omni_wa_messages VALUES
    ('${caseB.caseId}', '${caseB.accountId}', 'wa-a', 'chat', 'bad', 'customer', now(), 'Cross-case');`), /omni_wa_messages_binding_fk/);

  await psql(`UPDATE omni_wa_bindings SET active = false WHERE zernio_account = 'wa-a' AND zernio_chat = 'chat';`);
  assert.equal(await store.inbound(first), null);
  assert.equal(await store.outbound({ ...reply, sourceMessage: 'not-accepted' }), false);
  assert.equal(await value('SELECT count(*) FROM omni_wa_messages;'), '3');
  assert.equal((await store.voiceContext(activeCall)).history[1].text, first.text);
  await psql(`INSERT INTO omni_wa_messages
    SELECT '${caseA.caseId}', '${caseA.accountId}', 'wa-a', 'chat', 'bulk-' || i, 'customer',
      '2026-01-01T00:00:10Z'::timestamptz + i * interval '1 second', repeat('x', 1500)
    FROM generate_series(1, 30) AS i;`);
  const bounded = (await store.voiceContext(activeCall)).history;
  assert.equal(bounded.length, 24);
  assert.equal(bounded[0].at, '2026-01-01T00:00:17.000Z');
  assert.equal(bounded.at(-1).at, '2026-01-01T00:00:40.000Z');
  assert.ok(bounded.every(({ text }) => text.length === 1000));
});
