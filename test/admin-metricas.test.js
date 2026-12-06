'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');
const { makeMetricas } = require('../admin-metricas.mts');

function request(query) {
  const route = makeMetricas(query, (res, status, body) => Object.assign(res, { status, body }));
  return async (url = '/api/admin/metricas?period=2026-01', { role = 'admin', method = 'GET' } = {}) => {
    const headers = {};
    const res = { headers, setHeader: (key, value) => { headers[key] = value; } };
    await route({ method, url }, res, role);
    return res;
  };
}

test('métricas: rechaza roles, métodos y períodos inválidos antes de consultar', async () => {
  let calls = 0;
  const get = request(async () => { calls++; });
  for (const role of ['client', 'operator', '']) assert.equal((await get(undefined, { role })).status, 403);
  for (const method of ['POST', 'HEAD']) {
    const res = await get(undefined, { method });
    assert.equal(res.status, 405);
    assert.equal(res.headers.Allow, 'GET');
  }
  for (const query of ['', '?period=', '?period=2026-00', '?period=2026-13', '?period=2026-1',
    '?period=2026-01&period=2026-02', '?period=2026-01%0A', '?period=0000-01', '?period=2026-01%27']) {
    assert.equal((await get(`/api/admin/metricas${query}`)).status, 400, query);
  }
  assert.equal(calls, 0);
});

test('métricas: una consulta por petición; no expone errores de base de datos', async () => {
  let calls = 0;
  const output = { period: '2026-01', billing: [] };
  const get = request(async sql => {
    calls++;
    assert.match(sql, /DATE '2026-01-01'/);
    return JSON.stringify(output) + '\n';
  });
  const res = await get();
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, output);
  assert.equal(calls, 1);
  for (const query of [async () => { throw new Error('internal database error'); }, async () => 'not JSON']) {
    const error = await request(query)();
    assert.equal(error.status, 503);
    assert.deepEqual(error.body, { error: 'No se pudieron consultar las métricas' });
  }
});

test('métricas en Postgres: importes completos, estados y cohortes sin duplicados',
  { skip: process.env.METRICAS_TEST_POSTGRES !== '1', timeout: 50_000 }, async t => {
    const name = `waterx-metrics-${randomUUID()}`;
    const dockerArgs = ['--host', 'unix:///var/run/docker.sock'];
    const docker = (args, input) => execFileSync('docker', [...dockerArgs, ...args], {
      input, encoding: 'utf8', timeout: 15_000, stdio: ['pipe', 'pipe', 'pipe'],
    });
    docker(['run', '--rm', '-d', '--pull=never', '--network', 'none', '--name', name,
      '--tmpfs', '/var/lib/postgresql/data', '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', 'postgres:16-alpine']);
    t.after(() => docker(['rm', '-f', name]));
    let ready = false;
    for (let i = 0; i < 100 && !ready; i++) {
      ready = spawnSync('docker', [...dockerArgs, 'exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'],
        { timeout: 2000 }).status === 0;
      if (!ready) await delay(100);
    }
    assert.ok(ready, 'Postgres temporal debe estar listo');
    const sql = text => docker(['exec', '-i', name, 'psql', '-U', 'postgres', '-XqAt', '-v', 'ON_ERROR_STOP=1'], text);
    for (const file of ['db/schema.sql', 'db/client-office.sql']) sql(readFileSync(new URL(`../${file}`, `file://${__filename}`), 'utf8'));
    sql(`INSERT INTO accounts (account_id, name, address, meter)
      SELECT 'WX-00000' || i, 'Test', 'Test', 'M' || i FROM generate_series(1, 4) i;
      INSERT INTO client_bills (account_id, kind, folio, period, due_date, service_amount_clp, total_clp, payment_status) VALUES
        ('WX-000001','boleta','jul','2025-07-01','2025-08-15',999,999,'paid'),
        ('WX-000001','boleta','aug','2025-08-01','2025-09-15',0,1000,'paid'),
        ('WX-000001','boleta','sep','2025-09-01','2025-10-15',300,900,'paid'),
        ('WX-000001','factura','oct1','2025-10-01','2025-11-15',400,400,'paid'),
        ('WX-000002','boleta','oct2','2025-10-01','2025-11-15',NULL,600,'unknown'),
        ('WX-000002','factura','dec','2025-12-01','2026-01-15',NULL,600,'unknown'),
        ('WX-000001','boleta','jan1','2026-01-01','2026-02-15',700,1700,'paid'),
        ('WX-000001','factura','jan2','2026-01-01','2026-02-15',800,800,'unpaid'),
        ('WX-000002','boleta','jan3','2026-01-01','2026-02-15',900,2900,'unknown'),
        ('WX-000001','boleta','feb','2026-02-01','2026-03-15',999,999,'paid');
      INSERT INTO cases (case_id, account_id, subject, subject_key, status, opened_at) VALUES
        ('C-000001-000001','WX-000001','Test','a','open','2026-01-01 02:59:59+00'),
        ('C-000002-000001','WX-000001','Test','b','open','2026-01-01 03:00:00+00'),
        ('C-000003-000001','WX-000001','Test','c','in_progress','2026-02-01 02:59:59+00'),
        ('C-000004-000001','WX-000001','Test','d','resolved','2026-01-04 12:00:00+00'),
        ('C-000005-000001','WX-000001','Test','e','open','2026-02-01 03:00:00+00');
      INSERT INTO case_events (case_id, channel, actor, kind, note)
        SELECT 'C-000002-000001','internal','agent','note','Test' FROM generate_series(1, 4);
      INSERT INTO readings (reading_id, account_id, taken_at, value, legible) VALUES
        ('R-000001-000001','WX-000001','2026-01-01 02:59:59+00',10,true),
        ('R-000002-000001','WX-000001','2026-01-01 03:00:00+00',11,true),
        ('R-000003-000001','WX-000001','2026-01-04 12:00:00+00',9,true),
        ('R-000004-000001','WX-000001','2026-02-01 03:00:00+00',12,true),
        ('R-000001-000002','WX-000002','2026-02-01 02:59:59+00',1,true),
        ('R-000001-000003','WX-000003','2026-01-04 12:00:00+00',0,false),
        ('R-000002-000003','WX-000003','2026-01-05 12:00:00+00',2,true);
      INSERT INTO client_meter_photos (account_id, reading_id, taken_at, mime, picture)
        SELECT 'WX-000001','R-000002-000001','2026-01-01 03:00:00+00','image/png',decode('89504e470d0a1a0a','hex')
        FROM generate_series(1, 3);`);

    const get = request(async text => sql(text));
    const january = await get();
    assert.equal(january.status, 200);
    assert.deepEqual(january.body, {
      period: '2026-01',
      billing: [
        { period: '2025-08', documents: 1, missingServiceAmounts: 0, serviceClp: '0' },
        { period: '2025-09', documents: 1, missingServiceAmounts: 0, serviceClp: '300' },
        { period: '2025-10', documents: 2, missingServiceAmounts: 1, serviceClp: null },
        { period: '2025-11', documents: 0, missingServiceAmounts: 0, serviceClp: null },
        { period: '2025-12', documents: 1, missingServiceAmounts: 1, serviceClp: null },
        { period: '2026-01', documents: 3, missingServiceAmounts: 0, serviceClp: '2400' },
      ],
      documents: { total: 3, paid: 1, unpaid: 1, unknown: 1 },
      cases: { total: 3, open: 1, inProgress: 1, resolved: 1 },
      readings: { total: 5, illegible: 1, noBaseline: 2, rollback: 1, unitChange: 0 },
    });
    const empty = await get('/api/admin/metricas?period=2026-09');
    assert.equal(empty.status, 200);
    assert.ok(empty.body.billing.every(month => month.documents === 0 && month.serviceClp === null));
    for (const values of [empty.body.documents, empty.body.cases, empty.body.readings]) {
      assert.ok(Object.values(values).every(value => value === 0));
    }
  });
