'use strict';

const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { setTimeout: delay } = require('node:timers/promises');
const { test } = require('node:test');
const { ingest, readVoxiaCall } = require('../integrations/sip/ingest.cjs');

const cli = join(__dirname, '../integrations/sip/ingest.cjs');
const tenant = 'pilot-tenant';
const agent = 'pilot-agent';
const trunk = 'trunk-al3-kamailio';
const channel = `PJSIP/${trunk}-000000aF`;
const started = 1767225600.125;
const assigned = { caseId: 'C-000001-000001', accountId: 'WX-000001' };
const alternate = { caseId: 'C-000002-000001', accountId: 'WX-000002' };

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'waterx-sip-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sqlitePath = join(dir, 'fixture.sqlite3');
  const db = new DatabaseSync(sqlitePath);
  db.exec(`CREATE TABLE calls (id TEXT, tenant_id TEXT, agent_id TEXT, channel TEXT,
                              started REAL, ended REAL, status TEXT, PRIMARY KEY (id, tenant_id));
           CREATE TABLE turns (id INTEGER PRIMARY KEY, call_id TEXT, tenant_id TEXT,
                               role TEXT, text TEXT, created REAL);`);
  t.after(() => db.close());
  const addCall = db.prepare('INSERT INTO calls VALUES (?, ?, ?, ?, ?, ?, ?)');
  const addTurn = db.prepare('INSERT INTO turns VALUES (?, ?, ?, ?, ?, ?)');
  return {
    dir, sqlitePath, db,
    call(id, overrides = {}) {
      const rec = { tenant, agent, channel, started, ended: started + 20, status: 'completed', ...overrides };
      addCall.run(id, rec.tenant, rec.agent, rec.channel, rec.started, rec.ended, rec.status);
    },
    turn(callId, id, role, text, offset, turnTenant = tenant) {
      addTurn.run(id, callId, turnTenant, role, text, started + offset);
    },
    read(callId) { return readVoxiaCall({ sqlitePath, tenant, agent, trunk, callId }); },
    env: { SIP_INGEST_ENABLED: '1', SIP_VOXIA_DB: sqlitePath, SIP_VOXIA_TENANT: tenant,
      SIP_VOXIA_AGENT: agent, SIP_VOXIA_TRUNK: trunk, PGDATABASE: 'sip_test' },
  };
}

function args(callId, target = assigned) {
  return [cli, '--call-id', callId, '--case-id', target.caseId, '--account-id', target.accountId];
}

test('SQLite REAL epoch: lectura en orden estable, texto intacto y sin escribir el origen', (t) => {
  const f = fixture(t);
  f.call('call-ordered');
  f.call('decoy');
  const text = '   Texto sintetico: comillas \' " \\\n\\.\nfin.   ';
  f.turn('call-ordered', 1, 'assistant', 'Ultimo turno', 2.75);
  f.turn('call-ordered', 3, 'assistant', 'Segundo turno', 0.125);
  f.turn('call-ordered', 2, 'user', text, 0.125);
  f.turn('call-ordered', 4, 'system', 'No importar', 0.5);
  f.turn('call-ordered', 5, 'user', ' \n\t ', 0.6);
  f.turn('decoy', 6, 'user', 'No pertenece a la llamada', 1);
  const original = readFileSync(f.sqlitePath);
  assert.deepEqual(f.read('call-ordered'), {
    occurredAt: '2026-01-01T00:00:00.125000Z',
    transcript: [
      { speaker: 'customer', offsetSeconds: 0.125, text },
      { speaker: 'agent', offsetSeconds: 0.125, text: 'Segundo turno' },
      { speaker: 'agent', offsetSeconds: 2.75, text: 'Ultimo turno' },
    ],
  });
  assert.deepEqual(readFileSync(f.sqlitePath), original);
});

test('acepta el canal de una llamada saliente pedida a la API y rechaza variantes fuera de alcance', (t) => {
  const f = fixture(t);
  f.call('outbound', { channel: `PJSIP/+56912345678@${trunk}-000000bE` });
  f.turn('outbound', 2, 'user', 'Hola, pedi una llamada', 1);
  assert.equal(f.read('outbound').transcript.length, 1);
  for (const [id, channel] of [
    ['outbound-foreign-trunk', 'PJSIP/+56912345678@other-0001'],
    ['outbound-lookalike', `PJSIP/+56912345678@${trunk}-0001-0002`],
    ['outbound-two-at', `PJSIP/5691234567@x@${trunk}-0001`],
    ['outbound-trunk-lookalike', `PJSIP/+56912345678@${trunk}x-0001`],
    ['outbound-non-hex', `PJSIP/+56912345678@${trunk}-0001g`],
    ['outbound-spaces', ` PJSIP/+56912345678@${trunk}-0001`],
  ]) {
    f.call(id, { channel });
    assert.throws(() => f.read(id), { code: 'SOURCE_SCOPE' }, id);
  }
});

test('SQLite rechaza alcance incorrecto, ausencia, llamada abierta o sin texto, y epoch invalido', (t) => {
  const f = fixture(t);
  f.call('foreign-tenant', { tenant: 'other-tenant' });
  f.call('foreign-agent', { agent: 'other-agent' });
  f.call('foreign-trunk', { channel: 'PJSIP/other-0001' });
  f.call('trunk-lookalike', { channel: `${channel}-0001` });
  f.call('non-hex', { channel: `PJSIP/${trunk}-0001g` });
  f.call('trailing-newline', { channel: `${channel}\n` });
  f.call('foreign-turn');
  f.turn('foreign-turn', 1, 'assistant', 'Sintetico', 1, 'other-tenant');
  for (const id of ['foreign-tenant', 'foreign-agent', 'foreign-trunk', 'trunk-lookalike', 'non-hex',
    'trailing-newline', 'foreign-turn', 'not-found', "' OR 1=1 --"]) {
    assert.throws(() => f.read(id), { code: 'SOURCE_SCOPE' }, id);
  }
  f.call('active', { status: 'active' });
  assert.throws(() => f.read('active'), { code: 'INCOMPLETE' });
  f.call('blank');
  f.turn('blank', 2, 'user', '  \n\t', 1);
  assert.throws(() => f.read('blank'), { code: 'EMPTY' });
  f.call('iso', { started: '2026-01-01T00:00:00Z' });
  f.call('milliseconds', { started: started * 1000 });
  f.call('without-end', { ended: null });
  f.call('negative-offset');
  f.turn('negative-offset', 3, 'user', 'Sintetico', -1);
  for (const id of ['iso', 'milliseconds', 'without-end', 'negative-offset']) {
    assert.throws(() => f.read(id), { code: 'SOURCE_TIME' }, id);
  }
});

test('SQLite rechaza NUL y aplica limites por turno, total JSON y cantidad sin truncar', (t) => {
  const f = fixture(t);
  f.call('long-turn');
  f.turn('long-turn', 1, 'user', 'ñ'.repeat(8193), 1);
  f.call('long-transcript');
  for (let i = 2; i <= 41; i++) f.turn('long-transcript', i, 'user', 'x'.repeat(16 * 1024), 1);
  f.call('many-turns');
  for (let i = 42; i < 1043; i++) f.turn('many-turns', i, 'assistant', 'x', 1);
  f.call('nul-turn');
  f.turn('nul-turn', 1043, 'user', 'x\0y', 1);
  for (const id of ['long-turn', 'long-transcript', 'many-turns']) {
    assert.throws(() => f.read(id), { code: 'LIMIT' }, id);
  }
  assert.throws(() => f.read('nul-turn'), { code: 'SOURCE_TEXT' });
});

test('CLI opt-in, argumentos explicitos, errores sin volcar datos', (t) => {
  const f = fixture(t);
  const run = (argv, overrides) => spawnSync(process.execPath, argv, {
    env: { ...process.env, ...f.env, ...overrides }, encoding: 'utf8',
  });
  assert.equal(run([cli, '--help'], {}).status, 0);
  const disabled = run(args('test-call'), { SIP_INGEST_ENABLED: '0' });
  assert.equal(disabled.status, 2);
  assert.match(disabled.stderr, /desactivado/);
  assert.equal(run([cli, '--case-id', assigned.caseId], {}).status, 2);
  assert.equal(run([...args('a'), '--call-id=b'], {}).status, 2);
  const missing = run(args('test-call'), { SIP_VOXIA_DB: join(f.dir, 'not-present') });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /No se pudo leer el origen SQLite/);
  assert.doesNotMatch(missing.stderr, /not-present|test-call/);
  assert.throws(() => readFileSync(join(f.dir, 'not-present')), { code: 'ENOENT' });
});

test('PostgreSQL 16 aislado: CLI real, FK conjunta y vinculo de fuente inmutable para el importador', {
  skip: process.env.SIP_TEST_POSTGRES !== '1', timeout: 60000,
}, async (t) => {
  const f = fixture(t);
  const container = `waterx-sip-test-${randomUUID()}`;
  const dockerArgs = ['--host', 'unix:///var/run/docker.sock'];
  const dockerEnv = { PATH: process.env.PATH, HOME: process.env.HOME, LC_ALL: 'C' };
  const docker = (argv, input) => execFileSync('docker', [...dockerArgs, ...argv], {
    encoding: 'utf8', input, timeout: 15000, stdio: ['pipe', 'pipe', 'pipe'], env: dockerEnv,
  });
  const psql = (input) => docker(['exec', '-i', container, 'psql', '-XqAtv', 'ON_ERROR_STOP=1',
    '-U', 'postgres', '-d', 'sip_test'], input).trim();
  docker(['run', '-d', '--rm', '--pull=never', '--name', container, '--network', 'none',
    '--log-driver', 'none', '--tmpfs', '/var/lib/postgresql/data', '-e', 'POSTGRES_DB=sip_test',
    '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', 'postgres:16-alpine']);
  t.after(() => docker(['rm', '-f', container]));
  for (let attempt = 0; ; attempt++) {
    const ready = spawnSync('docker', [...dockerArgs, 'exec', container, 'pg_isready', '-h', '127.0.0.1',
      '-U', 'postgres', '-d', 'sip_test'], { timeout: 3000, env: dockerEnv });
    if (ready.status === 0) break;
    assert.ok(attempt < 39, 'PostgreSQL aislado no inicio');
    await delay(250);
  }
  psql(readFileSync(join(__dirname, '../db/schema.sql'), 'utf8'));
  const schema = readFileSync(join(__dirname, '../integrations/sip/schema.sql'), 'utf8');
  psql(schema);
  psql(schema);
  psql(`INSERT INTO accounts (account_id, name, address, meter) VALUES
          ('${assigned.accountId}', 'A', 'A', 'A'), ('${alternate.accountId}', 'B', 'B', 'B');
        INSERT INTO cases (case_id, account_id, subject, subject_key) VALUES
          ('${assigned.caseId}', '${assigned.accountId}', 'A', 'A'),
          ('${alternate.caseId}', '${alternate.accountId}', 'B', 'B');
        CREATE ROLE sip_ingest LOGIN;
        GRANT SELECT (case_id, account_id) ON cases TO sip_ingest;
        GRANT INSERT, SELECT (source_tenant, source_call) ON sip_case_calls TO sip_ingest;`);
  // The CLI still uses psql with its real stdin protocol, via the test-only docker socket wrapper.
  writeFileSync(join(f.dir, 'psql'), '#!/bin/sh\nexec docker --host unix:///var/run/docker.sock exec -i "$SIP_TEST_CONTAINER" psql -U sip_ingest -d sip_test "$@"\n', { mode: 0o700 });
  const env = { ...dockerEnv, ...f.env, PATH: `${f.dir}:${dockerEnv.PATH}`, SIP_TEST_CONTAINER: container };
  const callId = "pilot-call'\\-0001";
  const text = 'Marcador sintetico \' \\\n\\.\n\\q\nñ';
  f.call(callId);
  f.turn(callId, 1, 'user', text, 1.25);
  f.turn(callId, 2, 'assistant', 'respuesta sintetica', 2.5);
  const run = (target) => spawnSync(process.execPath, args(callId, target), { env, encoding: 'utf8', timeout: 35000 });
  for (const target of [{ ...assigned, accountId: alternate.accountId }, { ...assigned, caseId: 'C-000003-000001' }]) {
    const rejected = run(target);
    assert.equal(rejected.status, 1, rejected.stderr);
    assert.match(rejected.stderr, /caso no existe o no pertenece/);
  }
  assert.equal(psql('SELECT count(*) FROM sip_case_calls;'), '0');
  const linked = run(assigned);
  assert.equal(linked.status, 0, linked.stderr);
  assert.equal(linked.stdout.trim(), 'SIP: llamada vinculada.');
  assert.doesNotMatch(linked.stderr, /Marcador sintetico|pilot-call/);
  for (const target of [assigned, alternate]) {
    const replay = run(target);
    assert.equal(replay.status, 1, replay.stderr);
    assert.match(replay.stderr, /ya fue vinculada/);
  }
  f.db.prepare('UPDATE calls SET agent_id = ? WHERE id = ?').run('new-agent', callId);
  await assert.rejects(ingest({ callId, ...alternate }, { ...env, SIP_VOXIA_AGENT: 'new-agent' }), { code: 'REPLAY' });
  const row = JSON.parse(psql(`SET TIME ZONE 'UTC'; SELECT row_to_json(s) FROM sip_case_calls AS s;`));
  assert.deepEqual(row, {
    case_id: assigned.caseId, account_id: assigned.accountId, source_tenant: tenant, source_agent: agent,
    source_call: callId, occurred_at: '2026-01-01T00:00:00.125+00:00', transcript: [
      { speaker: 'customer', offsetSeconds: 1.25, text },
      { speaker: 'agent', offsetSeconds: 2.5, text: 'respuesta sintetica' },
    ],
  });
  assert.throws(() => psql(`SET ROLE sip_ingest; UPDATE sip_case_calls SET case_id = '${alternate.caseId}';`), /permission denied/);
  assert.throws(() => psql(`INSERT INTO sip_case_calls
    SELECT case_id, '${alternate.accountId}', source_tenant, source_agent, 'wrong-account', occurred_at, transcript
    FROM sip_case_calls;`), /sip_case_calls_case_fk/);
  assert.throws(() => psql(`UPDATE cases SET account_id = '${alternate.accountId}' WHERE case_id = '${assigned.caseId}';`), /sip_case_calls_case_fk/);

  f.call('race');
  f.turn('race', 3, 'user', 'sintetico', 0);
  const results = await Promise.allSettled([assigned, alternate].map((target) => ingest({ callId: 'race', ...target }, env)));
  assert.deepEqual(results.map((result) => result.reason?.code ?? result.status).sort(), ['REPLAY', 'fulfilled']);
  assert.equal(psql("SELECT count(*) FROM sip_case_calls WHERE source_call = 'race';"), '1');
});
