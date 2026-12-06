'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const { test } = require('node:test');
const { crearServidorTelemetria } = require('../lib/telemetria-http.ts');
const { crearInvocadorHttps, crearTelemetria, normalizarResumen } = require('../lib/telemetria.ts');
const { evaluarConsumo } = require('../lib/consumo-telemetria.ts');

const enRevision = [{ data_mode: 'aws', valid_captures: 0, review_captures: 3, covered_days: 0,
  total_liters: null, last_reading_liters: null }];

test('capturas en revisión conservan la lectura y el consumo como desconocidos', () => {
  const resumen = normalizarResumen(enRevision);
  assert.equal(resumen.estado, 'en_revision');
  assert.equal(resumen.lecturaAcumuladaM3, null);
  assert.equal(resumen.consumoObservadoM3, null);
  assert.equal(resumen.capturasEnRevision, 3);
  assert.throws(() => normalizarResumen([{ ...enRevision[0], data_mode: 'demo' }]));
});

test('el lector conserva los decimales reales y requiere la cuenta vinculada', async () => {
  const leer = crearTelemetria(async () => [{ ...enRevision[0], valid_captures: 2, covered_days: 1,
    total_liters: 125, last_reading_liters: 80125 }]);
  assert.equal(await leer('WX-000002'), null);
  const resumen = await leer('WX-000001');
  assert.equal(resumen.lecturaAcumuladaM3, 80.125);
  assert.equal(resumen.consumoObservadoM3, 0.125);
  assert.equal(resumen.diasPeriodo, 30);
});

test('el estado público no divulga datos y los canales autenticados leen el mismo contexto', async (t) => {
  const token = 'test-token-not-for-production-12345';
  const server = crearServidorTelemetria({ token, consultar: crearTelemetria(async () => enRevision) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const status = await fetch(`${base}/api/telemetria/estado`);
  assert.deepEqual(await status.json(), { estado: 'configurado' });
  const path = '/api/telemetria/contexto/WX-000001';
  assert.equal((await fetch(base + path)).status, 401);
  const headers = { Authorization: `Bearer ${token}` };
  const a = await fetch(base + path, { headers });
  const b = await fetch(base + path, { headers });
  assert.deepEqual(await a.json(), await b.json());
});

test('web y Voxia consultan la misma lectura de la cuenta de demostración', async (t) => {
  const token = 'test-token-not-for-production-12345';
  const server = crearServidorTelemetria({
    token, voxiaTenant: 'al3-test',
    consultar: crearTelemetria(async () => [{ ...enRevision[0], valid_captures: 1, last_reading_liters: 80 }]),
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const web = await fetch(base + '/api/ingesta?accountId=000001').then(response => response.json());
  assert.equal(web.telemetria.accountId, 'WX-000001');
  assert.equal(web.telemetria.lecturaAcumuladaM3, 0.08);
  assert.equal(web.telemetria.consumoObservadoM3, null);
  assert.equal(web.telemetria.cuenta, undefined);
  assert.equal((await fetch(base + '/api/ingesta?accountId=WX-000002')).status, 404);
  const url = base + '/api/telemetria/canales';
  const consultar = (query, tenant_id = 'al3-test', auth = token) => fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + auth },
    body: JSON.stringify({ operation: 'lookup', tenant_id, query }),
  });
  assert.equal((await consultar('Cuenta 01', 'al3-test', 'wrong')).status, 401);
  assert.equal((await consultar('Cuenta 01', 'another-tenant')).status, 403);
  assert.deepEqual(await (await consultar('Lectura de WX-000002')).json(), { estado: 'cuenta_no_vinculada' });
  assert.deepEqual(await (await consultar('Cuenta 01')).json(), web.telemetria);
});

test('el portal solo entrega el historial al cliente con una sesión de la cuenta vinculada', async (t) => {
  const cookie = 'demo_sid=fixture';
  const id = '0'.repeat(32);
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xff, 0xd9]);
  const invocar = async () => ({
    resumen: [{ ...enRevision[0], valid_captures: 1, last_reading_liters: 80 }],
    diarias: [{ day: '2026-12-06', valid_captures: 1, review_captures: 3, coverage: false, consumption_liters: null }],
    capturas: [
      { time: '2026-12-06T07:25:24Z', status: 'NEEDS_REVIEW', capture_id: id, jpeg_bytes: 100 },
      { time: '2026-12-06T06:12:00Z', status: 'READING', quality: 'missing_baseline', confidence: 74.5 },
    ],
  });
  const server = crearServidorTelemetria({ token: 'test', consultar: crearTelemetria(invocar),
    foto: async capture => capture === id ? jpeg : null },
    async (url, init) => {
      assert.equal(url, 'http://127.0.0.1:5184/api/auth/me');
      return Response.json({ role: 'client', accountId: init.headers.Cookie === cookie ? 'WX-000001' : 'WX-000002' });
    });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const path = base + '/api/telemetria/cliente';
  assert.equal((await fetch(path)).status, 401);
  assert.equal((await fetch(path, { headers: { Cookie: 'demo_sid=other' } })).status, 403);
  const data = await fetch(path, { headers: { Cookie: cookie } }).then(response => response.json());
  assert.equal(data.numeroCliente, '90571234');
  assert.deepEqual(data.ultimaLectura, { fecha: '2026-12-06T06:12:00Z', confianza: 74.5 });
  assert.deepEqual(data.ultimaCaptura, { fecha: '2026-12-06T07:25:24Z', estado: 'revision' });
  assert.deepEqual(data.historial, [{ fecha: '2026-12-06', litros: null, validas: 1, revision: 3 }]);
  assert.deepEqual(data.fotos, [{ id, fecha: '2026-12-06T07:25:24Z', estado: 'revision' }]);
  const publicData = await fetch(base + '/api/ingesta?accountId=000001').then(response => response.json());
  assert.equal(publicData.telemetria.historial, undefined);
  assert.equal(publicData.telemetria.fotos, undefined);
  assert.equal(publicData.telemetria.fotosValidadas, undefined);
  assert.equal(publicData.telemetria.numeroCliente, undefined);
  const evidence = path + '/foto/' + id + '.jpg';
  assert.equal((await fetch(evidence)).status, 401);
  assert.equal((await fetch(evidence, { headers: { Cookie: 'demo_sid=other' } })).status, 403);
  const original = await fetch(evidence, { headers: { Cookie: cookie } });
  assert.equal(original.headers.get('content-type'), 'image/jpeg');
  assert.equal(original.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(Buffer.from(await original.arrayBuffer()), jpeg);
});

test('proyecta el cierre con cobertura suficiente e identifica tres días de aumento sostenido', () => {
  const ahora = new Date('2026-12-11T15:00:00Z');
  const dias = Array.from({ length: 10 }, (_, index) => '2026-12-' + String(index + 1).padStart(2, '0'));
  const diarias = dias.map((day, index) => ({ day, coverage: true, consumption_liters: index < 7 ? 100 : 300 }));
  const capturas = dias.flatMap(day => ['04:00:00', '21:30:00'].map(time => ({
    status: 'READING', time: day + 'T' + time + 'Z', reading_liters: 80, quality: 'ok',
  })));
  const resultado = evaluarConsumo('Santiago', diarias, capturas, ahora);
  assert.equal(resultado.patronConsumo, 'anormal_sostenido');
  assert.deepEqual(resultado.cierreMes, {
    mes: '2026-12', consumoObservadoLitros: 1600, montoObservadoClp: 3265,
    consumoProyectadoLitros: 4960, montoReferencialClp: 8078, diasBase: 10,
  });
  assert.equal(evaluarConsumo('Santiago', diarias, [], ahora).cierreMes.montoReferencialClp, null);
});

test('el monto con consumo medido cero conserva el cargo fijo y la falta de datos conserva el costo desconocido', () => {
  const ahora = new Date('2026-12-06T14:00:00Z');
  const medido = evaluarConsumo('Santiago', [
    { day: '2026-12-06', coverage: true, consumption_liters: 0 },
  ], [], ahora);
  assert.equal(medido.cierreMes.montoObservadoClp, 973);
  assert.equal(medido.cierreMes.montoReferencialClp, null);
  assert.equal(evaluarConsumo('Santiago', [], [], ahora).cierreMes.montoObservadoClp, null);
});

test('la galería validada conserva fotos anteriores a las últimas capturas en revisión', () => {
  const id = 'a'.repeat(32);
  const pendientes = Array.from({ length: 6 }, (_, i) => ({
    time: '2026-12-06T08:05:00Z', status: 'NEEDS_REVIEW', capture_id: String(i).repeat(32), jpeg_bytes: 100,
  }));
  const resumen = normalizarResumen({
    resumen: [{ ...enRevision[0], valid_captures: 1, last_reading_liters: 80 }],
    capturas: [...pendientes,
      { status: 'READING', quality: 'ok', time: '2026-12-06T07:32:04Z', capture_id: id, jpeg_bytes: 100 }],
  });
  assert.equal(resumen.fotos.length, 6);
  assert.deepEqual(resumen.fotosValidadas, [{ id, fecha: '2026-12-06T07:32:04Z', estado: 'validada' }]);
});

test('los JPEG salen por el lector de evidencia de AWS y las métricas conservan su origen', async () => {
  const metricas = 'https://metricas.lambda-url.us-east-2.on.aws/';
  const fotos = 'https://evidencia.lambda-url.us-east-2.on.aws/';
  const id = 'a'.repeat(32);
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xff, 0xd9]);
  const urls = [];
  const invocador = crearInvocadorHttps(metricas, 'test-only', async (url, options) => {
    urls.push(String(url));
    assert.equal(options.headers.Authorization, 'Bearer test-only');
    assert.equal(options.redirect, 'error');
    return url.href.startsWith(fotos)
      ? new Response(jpeg, { headers: { 'Content-Type': 'image/jpeg' } })
      : Response.json(enRevision);
  }, fotos);
  await invocador.resumen();
  assert.deepEqual(await invocador.foto(id), jpeg);
  assert.equal(await invocador.foto('invalid'), null);
  assert.deepEqual(urls, [
    metricas + 'summary', metricas + 'daily', metricas + 'captures', fotos + 'foto/' + id + '.jpg',
  ]);
});
