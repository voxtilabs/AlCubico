'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { setTimeout:delay } = require('node:timers/promises');

const root = join(__dirname, '..');
const HERRAMIENTA = join(root, 'tools/poblar-gestion-demo.cjs');
const { REF, TARIFAS, ESPACIO_AJENO, construirSemilla, generarSQL } = require(HERRAMIENTA);
const SUMA_M3 = TARIFAS.aguaPotableClpM3 + TARIFAS.recoleccionClpM3 + TARIFAS.tratamientoClpM3;

function mesSiguiente(mes) {
  const [anio, mesNum] = mes.split('-').map(Number);
  const total = anio * 12 + (mesNum - 1) + 1;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
}

// Réplica de la lógica de resultado del panel (admin-gestion.mts) para comparar.
function lecturaPanel(cuenta, mes) {
  const lecturas = cuenta.lecturas;
  const i = lecturas.findIndex(l => l.mes === mes);
  if (i < 0) return null;
  const cur = lecturas[i];
  const prev = i > 0 ? lecturas[i - 1] : null;
  const result = !cur.legible ? 'ilegible'
    : !prev || !prev.legible ? 'sin_base'
    : cur.valor < prev.valor ? 'retroceso' : 'comparable';
  const deltaM3 = cur.legible && prev && prev.legible && cur.valor >= prev.valor ? cur.valor - prev.valor : null;
  return {
    readingId: `R-${mes.replace('-', '')}-${cuenta.id.slice(3)}`,
    value: cur.legible ? cur.valor : null,
    deltaM3,
    result,
    photos: 0
  };
}

test('CLI: dry run por defecto, SQL solo con --sql y argumentos desconocidos rechazados', () => {
  const dry = spawnSync(process.execPath, [HERRAMIENTA], { encoding: 'utf8' });
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /dry run/i);
  assert.match(dry.stdout, /WX-880201/);
  assert.doesNotMatch(dry.stdout, /INSERT INTO|BEGIN;/);

  const conSql = spawnSync(process.execPath, [HERRAMIENTA, '--sql'], { encoding: 'utf8' });
  assert.equal(conSql.status, 0, conSql.stderr);
  assert.match(conSql.stdout, /^-- poblar-gestion-demo\.cjs/);
  assert.match(conSql.stdout, /BEGIN;/);
  assert.match(conSql.stdout, /COMMIT;/);
  assert.equal(conSql.stdout.endsWith('\n'), true);

  const ayuda = spawnSync(process.execPath, [HERRAMIENTA, '--help'], { encoding: 'utf8' });
  assert.equal(ayuda.status, 0);
  assert.match(ayuda.stdout, /--sql/);

  const raro = spawnSync(process.execPath, [HERRAMIENTA, '--aplicar'], { encoding: 'utf8' });
  assert.equal(raro.status, 2);
  assert.match(raro.stderr, /no reconocido/);
  assert.doesNotMatch(raro.stdout, /INSERT INTO/);
});

test('repetición: dos corridas generan exactamente el mismo SQL (determinista)', () => {
  assert.equal(generarSQL(construirSemilla()), generarSQL(construirSemilla()));
  const primera = execFileSync(process.execPath, [HERRAMIENTA, '--sql'], { encoding: 'utf8' });
  const segunda = execFileSync(process.execPath, [HERRAMIENTA, '--sql'], { encoding: 'utf8' });
  assert.equal(primera, segunda);
  assert.equal(primera, generarSQL(construirSemilla()));
});

test('el SQL generado solo inserta en su espacio: sin modificaciones, sin now(), sin conversaciones', () => {
  const sql = generarSQL(construirSemilla());
  const sinComentarios = sql.split('\n').filter(linea => !/^\s*--/.test(linea)).join('\n');
  assert.doesNotMatch(sinComentarios, /\b(UPDATE|DELETE|DROP|TRUNCATE|ALTER|CREATE|GRANT|REVOKE)\b/i);
  assert.doesNotMatch(sinComentarios, /now\(\)/);
  const destinos = [...sinComentarios.matchAll(/INSERT INTO public\.([a-z_]+)/g)].map(m => m[1]);
  assert.deepEqual(destinos.sort(), ['accounts', 'cases', 'client_bills', 'readings']);
  assert.ok((sinComentarios.match(/ON CONFLICT[^;]*DO NOTHING/g) || []).length >= 4, 'INSERT con ON CONFLICT DO NOTHING');
  assert.ok((sinComentarios.match(/RAISE EXCEPTION/g) || []).length >= 5, 'bloques fail closed');
  assert.match(sql, /BEGIN;/);
  assert.match(sql, /COMMIT;/);
});

test('espacio exclusivo nuevo: ni WX-000001, ni WX-854859, ni WX-890101..WX-890112', () => {
  const semilla = construirSemilla();
  const ids = semilla.cuentas.map(c => c.id);
  assert.deepEqual(ids, Array.from({ length: 12 }, (_, i) => `WX-8802${String(i + 1).padStart(2, '0')}`));
  for (const ajeno of ESPACIO_AJENO) assert.ok(!ids.includes(ajeno), `colisión con ${ajeno}`);
  for (const l of semilla.lecturas) assert.match(l.readingId, new RegExp(`^R-\\d{6}-${l.cuenta.slice(3)}$`));
  for (const d of semilla.documentos) assert.ok(d.folio.endsWith(d.cuenta.slice(3)));
  for (const c of semilla.casos) assert.ok(c.id.endsWith(c.cuenta.slice(3)));
  assert.ok(!semilla.lecturas.some(l => /^R-\d{6}-0000\d\d$/.test(l.readingId)), 'no pisa lecturas de db/seed.sql');
  assert.ok(!semilla.documentos.some(d => d.folio.includes('854859')), 'no pisa folios de fixtures/oficina');
});

test('12 suministros con estados distintos de lectura y de pago en varios meses', () => {
  const semilla = construirSemilla();
  assert.equal(semilla.cuentas.length, 12);
  assert.equal(semilla.lecturas.length, 81);
  assert.equal(semilla.documentos.length, 64);
  assert.equal(semilla.casos.length, 3);

  const meses = [...new Set(semilla.lecturas.map(l => l.mes))].sort();
  assert.ok(meses.length >= 6, 'varios meses');
  assert.equal(meses[0], '2026-06');
  assert.equal(meses[meses.length - 1], '2026-12');

  const resultados = new Set();
  for (const cuenta of semilla.cuentas) {
    cuenta.lecturas.forEach((cur, i) => {
      const prev = i > 0 ? cuenta.lecturas[i - 1] : null;
      resultados.add(!cur.legible ? 'ilegible' : !prev || !prev.legible ? 'sin_base' : cur.valor < prev.valor ? 'retroceso' : 'comparable');
    });
  }
  for (const estado of ['comparable', 'ilegible', 'sin_base', 'retroceso']) {
    assert.ok(resultados.has(estado), `falta estado de lectura ${estado}`);
  }
  assert.ok(semilla.lecturas.every(l => l.unidad === 'm3'), 'unidad única del esquema');

  const pagos = new Set(semilla.documentos.map(d => d.estadoPago));
  assert.deepEqual([...pagos].sort(), ['paid', 'unknown', 'unpaid']);
  assert.ok(semilla.documentos.some(d => d.kind === 'boleta') && semilla.documentos.some(d => d.kind === 'factura'));
  assert.ok(semilla.documentos.some(d => d.estadoPago === 'unpaid' && d.vencimiento < REF), 'impaga vencida a la fecha de referencia');
  assert.ok(semilla.documentos.some(d => d.estadoPago === 'unpaid' && d.vencimiento > REF), 'impaga no vencida');
  assert.ok(semilla.documentos.some(d => d.volumen === 0), 'mes de consumo cero (solo cargo fijo)');
});

test('importes y fechas que cuadran con las lecturas de la semilla', () => {
  const semilla = construirSemilla();
  for (const cuenta of semilla.cuentas) {
    const emitibles = [];
    for (let i = 1; i < cuenta.lecturas.length; i += 1) {
      const prev = cuenta.lecturas[i - 1];
      const cur = cuenta.lecturas[i];
      if (prev.legible && cur.legible && cur.valor >= prev.valor) emitibles.push({ mes: cur.mes, volumen: cur.valor - prev.valor });
    }
    assert.deepEqual(Object.keys(cuenta.pagos).sort(), emitibles.map(e => e.mes).sort(), `${cuenta.id}: pagos declarados = meses emitibles`);
    for (const e of emitibles) {
      const d = semilla.documentos.find(x => x.cuenta === cuenta.id && x.periodo === `${e.mes}-01`);
      assert.ok(d, `falta documento de ${cuenta.id} ${e.mes}`);
      assert.equal(d.volumen, e.volumen);
      assert.equal(d.totalClp, TARIFAS.cargoFijoClp + e.volumen * SUMA_M3);
      assert.equal(d.servicioClp, d.totalClp);
      assert.equal(d.vencimiento, `${mesSiguiente(e.mes)}-20`);
      assert.match(d.periodo, /^(\d{4})-(0[1-9]|1[0-2])-01$/);
      assert.equal(d.folio, `DEMO-${d.kind === 'boleta' ? 'AL3B' : 'AL3'}-${e.mes.slice(5)}-${cuenta.id.slice(3)}`);
    }
  }
});

test('casos con folio, marcados como muestra y sin ningún evento', () => {
  const semilla = construirSemilla();
  for (const caso of semilla.casos) {
    assert.match(caso.id, /^C-\d{6}-\d{6}$/);
    assert.ok(['open', 'in_progress', 'resolved'].includes(caso.estado));
    assert.match(caso.asunto, /\(muestra demo\)$/);
    assert.deepEqual(caso.eventos, [], 'sin conversaciones ficticias');
    assert.ok(semilla.lecturas.some(l => l.cuenta === caso.cuenta));
  }
  assert.ok(semilla.casos.some(c => /DEMO-AL3[B]?-\d{2}-\d{6}/.test(c.asunto)), 'un asunto cita el folio de un documento');
  assert.ok(semilla.casos.some(c => c.estado === 'open' && c.cargoBloqueado));
  assert.ok(semilla.casos.some(c => c.estado === 'in_progress' && c.cargoBloqueado));
  assert.ok(semilla.casos.some(c => c.estado === 'resolved' && !c.cargoBloqueado));
  const claves = semilla.casos.map(c => `${c.cuenta}/${c.clave}`);
  assert.equal(new Set(claves).size, claves.length);
});

test('aplicación real: idempotente al repetir, respeta lo ajeno y falla cerrado ante colisión',
  { skip: process.env.GESTION_SEED_POSTGRES !== '1', timeout: 180000 }, async t => {
    const nombre = 'waterx-gestion-' + randomUUID();
    const host = ['--host', 'unix:///var/run/docker.sock'];
    const docker = (cmd, input) => execFileSync('docker', [...host, ...cmd], {
      input, encoding: 'utf8', timeout: 60000, maxBuffer: 16 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe']
    });
    docker(['run', '--rm', '-d', '--pull=never', '--network', 'none', '--name', nombre,
      '--tmpfs', '/var/lib/postgresql/data', '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', 'postgres:16-alpine']);
    t.after(() => { try { docker(['rm', '-f', nombre]); } catch { /* ya removido */ } });
    for (let i = 0; i < 150; i += 1) {
      if (spawnSync('docker', [...host, 'exec', nombre, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'], { timeout: 10000 }).status === 0) break;
      await delay(100);
    }
    const sql = q => docker(['exec', '-i', nombre, 'psql', '-U', 'postgres', '-XqAt', '-v', 'ON_ERROR_STOP=1'], q);
    const n = q => Number(sql(q).trim());

    for (const f of ['db/schema.sql', 'db/client-office.sql', 'db/seed.sql']) sql(readFileSync(join(root, f), 'utf8'));
    // Cuenta ajena preexistente (por ejemplo, del bloque WX-890101..WX-890112): la semilla no debe tocarla.
    sql(`INSERT INTO accounts VALUES ('WX-890101','Cuenta Existente','Calle Externa 1','MET-EXT','residencial')`);

    const semilla = construirSemilla();
    const semillaSql = generarSQL(semilla);
    sql(semillaSql); // 1ª aplicación
    sql(semillaSql); // repetición: no debe duplicar nada

    assert.equal(n('SELECT count(*) FROM accounts'), 17);          // 4 semilla + 1 ajena + 12 nuevas
    assert.equal(n('SELECT count(*) FROM readings'), 90);          // 9 semilla + 81 nuevas
    assert.equal(n('SELECT count(*) FROM client_bills'), 64);
    assert.equal(n('SELECT count(*) FROM cases'), 15);             // 12 semilla (4 + 8 historia) + 3 nuevas
    assert.equal(n('SELECT count(*) FROM case_events'), 28);       // solo los de db/seed.sql: la muestra no crea conversaciones
    assert.equal(sql(`SELECT name FROM accounts WHERE account_id='WX-000002'`).trim(), 'Nombre Sintético Dos');
    assert.equal(sql(`SELECT name FROM accounts WHERE account_id='WX-890101'`).trim(), 'Cuenta Existente');
    assert.equal(n(`SELECT count(*) FROM case_events WHERE case_id IN ('C-202611-880203','C-202612-880209','C-202610-880212')`), 0);
    assert.equal(sql(`SELECT status FROM cases WHERE case_id='C-202610-880212'`).trim(), 'resolved');
    assert.equal(sql(`SELECT billing_blocked FROM cases WHERE case_id='C-202611-880203'`).trim(), 't');
    assert.equal(n(`SELECT count(*) FROM client_bills WHERE folio='DEMO-AL3-09-880212'`), 1);

    // Importes cuadran en la base: total = cargo fijo + volumen × tarifa por m³ contra las lecturas.
    const descuadres = n(`SELECT count(*) FROM public.client_bills AS b
      JOIN LATERAL (SELECT r.value AS valor, r.legible AS legible FROM public.readings AS r
        WHERE r.account_id = b.account_id AND r.taken_at >= b.period AND r.taken_at < b.period + INTERVAL '1 month'
        ORDER BY r.taken_at DESC LIMIT 1) AS actual ON true
      JOIN LATERAL (SELECT r.value AS valor FROM public.readings AS r
        WHERE r.account_id = b.account_id AND r.taken_at < b.period
        ORDER BY r.taken_at DESC LIMIT 1) AS previa ON true
      WHERE actual.legible = false OR actual.valor < previa.valor
         OR b.total_clp <> 1260 + (actual.valor - previa.valor) * 1387
         OR b.service_amount_clp IS DISTINCT FROM b.total_clp`);
    assert.equal(descuadres, 0, 'documentos descuadrados contra lecturas');

    // Los paneles de gestión ven los estados esperados.
    const { makeGestion } = require('../admin-gestion.mts');
    const gestion = makeGestion(async q => sql(q), (r, status, body) => Object.assign(r, { status, body }));
    const res = {};
    await gestion({ method: 'GET', url: '/?period=2026-11' }, res, 'lecturas', 'admin');
    assert.equal(res.status, 200);
    for (const cuenta of semilla.cuentas) {
      const fila = res.body.rows.find(r => r.accountId === cuenta.id);
      assert.ok(fila, `lectura de ${cuenta.id} en 2026-11`);
      const esperado = lecturaPanel(cuenta, '2026-11');
      assert.equal(fila.readingId, esperado.readingId);
      assert.equal(fila.value, esperado.value);
      assert.equal(fila.deltaM3, esperado.deltaM3);
      assert.equal(fila.result, esperado.result);
      assert.equal(fila.photos, 0);
    }
    assert.equal(res.body.rows.find(r => r.accountId === 'WX-880203').result, 'ilegible');
    assert.equal(res.body.rows.find(r => r.accountId === 'WX-880211').deltaM3, 0);

    await gestion({ method: 'GET', url: '/?period=2026-10' }, res, 'cobranza', 'admin');
    assert.equal(res.status, 200);
    const octubre = semilla.documentos.filter(d => d.periodo === '2026-10-01');
    assert.equal(octubre.length, 12);
    assert.equal(res.body.rows.length, 12);
    for (const d of octubre) {
      const fila = res.body.rows.find(r => r.folio === d.folio);
      assert.ok(fila, `documento ${d.folio} en el panel`);
      assert.equal(fila.accountId, d.cuenta);
      assert.equal(fila.kind, d.kind);
      assert.equal(fila.dueDate, d.vencimiento);
      assert.equal(fila.totalClp, d.totalClp);
      assert.equal(fila.serviceClp, d.servicioClp);
      assert.equal(fila.paymentStatus, d.estadoPago);
    }
    assert.equal(res.body.rows.find(r => r.folio === 'DEMO-AL3B-10-880202').overdue, true);
    assert.equal(res.body.rows.find(r => r.folio === 'DEMO-AL3-10-880207').overdue, true);

    // Fail closed: una cuenta ajena dentro del espacio propio aborta sin modificar nada.
    sql(`UPDATE accounts SET name='Cuenta Ajena' WHERE account_id='WX-880205'`);
    let fallo = null;
    try { sql(semillaSql); } catch (e) { fallo = e; }
    assert.ok(fallo, 'se esperaba el fallo por colisión');
    assert.match(`${fallo.message}${String(fallo.stderr || '')}`, /poblar-gestion-demo: cuenta preexistente ajena/);
    assert.equal(sql(`SELECT name FROM accounts WHERE account_id='WX-880205'`).trim(), 'Cuenta Ajena', 'la semilla no sobrescribe');
    assert.equal(sql(`SELECT name FROM accounts WHERE account_id='WX-890101'`).trim(), 'Cuenta Existente');
    assert.equal(n('SELECT count(*) FROM accounts'), 17);
    assert.equal(n('SELECT count(*) FROM client_bills'), 64);
    assert.equal(n('SELECT count(*) FROM case_events'), 28);
  });
