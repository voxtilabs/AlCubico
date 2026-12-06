'use strict';

/**
 * Tests del panel BI del administrador (lib/bi.ts).
 *
 * Cubre: cada métrica con datos falsos inyectados, resolución determinista de
 * preguntas a UNA métrica del catálogo, `sin_metrica` cuando no corresponde,
 * `ejecutar` por nombre, y que la pregunta nunca dispara SQL/código (no hay
 * eval/new Function y texto raro no lanza).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { crearBI, METRICAS } = require('../lib/bi.ts');

// ---- fakes inyectables --------------------------------------------------

function lectura({ accountId, value, takenAt, legible, readingId, captureId }) {
  return {
    readingId: readingId || ('R-' + accountId + '-' + takenAt),
    accountId,
    captureId: captureId || (accountId + ':' + takenAt),
    takenAt,
    value,
    unit: 'm3',
    evidence: { type: 'photo', legible, hash: 'h-' + takenAt }
  };
}

function crearIngestaFake(lecturas, cuentas) {
  return {
    cuentas: cuentas || [],
    listar(accountId) {
      return lecturas
        .filter((r) => accountId === undefined || String(r.accountId) === String(accountId))
        .slice()
        .sort((a, b) => (a.takenAt < b.takenAt ? -1 : a.takenAt > b.takenAt ? 1 : 0));
    }
  };
}

function crearCasosFake(casos) {
  return {
    listarTodo() { return casos.slice(); }
  };
}

function crearBandejaFake({ salidasPendientes = 0 } = {}) {
  return {
    metricas() {
      return {
        casos: 0,
        abiertos: 0,
        porCanal: { whatsapp: 0, sip: 0 },
        salidasPendientes,
        salidasEnviadas: 0,
        salidasAgotadas: 0
      };
    }
  };
}

// ---- dataset base -------------------------------------------------------

function depsBase() {
  const lecturas = [
    // WX-000001: t1->t2 cargo (periodo 2027-01, consumo 50); t3 ilegible.
    lectura({ accountId: 'WX-000001', value: 100, takenAt: '2026-12-01T10:00:00.000Z', legible: true }),
    lectura({ accountId: 'WX-000001', value: 150, takenAt: '2027-01-01T10:00:00.000Z', legible: true }),
    lectura({ accountId: 'WX-000001', value: 220, takenAt: '2027-02-01T10:00:00.000Z', legible: false }),
    // WX-000002: t1->t2 cargo (periodo 2027-01, consumo 20).
    lectura({ accountId: 'WX-000002', value: 10, takenAt: '2026-12-15T10:00:00.000Z', legible: true }),
    lectura({ accountId: 'WX-000002', value: 30, takenAt: '2027-01-15T10:00:00.000Z', legible: true })
  ];
  const casos = [
    { caseId: 'C-1', accountId: 'WX-000001', status: 'open', events: [{ channel: 'whatsapp' }] },
    { caseId: 'C-2', accountId: 'WX-000002', status: 'open', events: [{ channel: 'sip' }] },
    { caseId: 'C-3', accountId: 'WX-000002', status: 'closed', events: [{ channel: 'whatsapp' }, { channel: 'sip' }] }
  ];
  return {
    ingesta: crearIngestaFake(lecturas, ['WX-000001', 'WX-000002']),
    casos: crearCasosFake(casos),
    bandeja: crearBandejaFake({ salidasPendientes: 3 }),
    tarifa: 2 // CLP por m3 (entero, evita montos inventados no enteros)
  };
}

// ---- catálogo -----------------------------------------------------------

test('bi: METRICAS expone al menos las 5 métricas permitidas con nombre/descripcion/calcular', () => {
  const nombres = METRICAS.map((m) => m.nombre);
  for (const esperado of [
    'capturas_pendientes_revision',
    'cargos_emitidos',
    'reclamos_por_canal',
    'consumo_por_cuenta',
    'salidas_pendientes'
  ]) {
    assert.ok(nombres.includes(esperado), 'falta ' + esperado);
  }
  for (const m of METRICAS) {
    assert.equal(typeof m.nombre, 'string');
    assert.equal(typeof m.descripcion, 'string');
    assert.equal(typeof m.calcular, 'function');
  }
});

// ---- cada métrica con datos falsos --------------------------------------

test('bi: capturas_pendientes_revision cuenta lecturas con legible===false', () => {
  const bi = crearBI(depsBase());
  assert.equal(bi.ejecutar('capturas_pendientes_revision'), 1);
});

test('bi: cargos_emitidos cuenta cargos calculables (2 lecturas legibles consecutivas por cuenta)', () => {
  const bi = crearBI(depsBase());
  assert.equal(bi.ejecutar('cargos_emitidos'), 2);
  // filtro por cuenta
  assert.equal(bi.ejecutar('cargos_emitidos', { accountId: 'WX-000001' }), 1);
});

test('bi: cargos_emitidos respeta el filtro opcional periodo', () => {
  const bi = crearBI(depsBase());
  assert.equal(bi.ejecutar('cargos_emitidos', { periodo: '2027-01' }), 2);
  assert.equal(bi.ejecutar('cargos_emitidos', { periodo: '2030-01' }), 0);
});

test('bi: cargos_emitidos no cuenta pares donde alguna lectura es ilegible', () => {
  const deps = depsBase();
  deps.ingesta = crearIngestaFake(
    [
      lectura({ accountId: 'WX-X', value: 5, takenAt: '2027-01-01T00:00:00.000Z', legible: true }),
      lectura({ accountId: 'WX-X', value: 9, takenAt: '2027-02-01T00:00:00.000Z', legible: false })
    ],
    ['WX-X']
  );
  const bi = crearBI(deps);
  assert.equal(bi.ejecutar('cargos_emitidos'), 0);
});

test('bi: reclamos_por_canal cuenta casos por canal (whatsapp/sip)', () => {
  const bi = crearBI(depsBase());
  assert.deepEqual(bi.ejecutar('reclamos_por_canal'), { whatsapp: 2, sip: 2 });
});

test('bi: consumo_por_cuenta suma m3 por cuenta', () => {
  const bi = crearBI(depsBase());
  assert.deepEqual(bi.ejecutar('consumo_por_cuenta'), {
    'WX-000001': 470,
    'WX-000002': 40
  });
  assert.deepEqual(bi.ejecutar('consumo_por_cuenta', { accountId: 'WX-000002' }), {
    'WX-000002': 40
  });
});

test('bi: salidas_pendientes toma el outbox de la bandeja', () => {
  const bi = crearBI(depsBase());
  assert.equal(bi.ejecutar('salidas_pendientes'), 3);
});

test('bi: salidas_pendientes cae a bandeja.listar().salidas si no hay metricas()', () => {
  const deps = depsBase();
  deps.bandeja = {
    listar() {
      return [
        { salidas: [{ estado: 'pendiente' }, { estado: 'fallido' }, { estado: 'enviado' }] },
        { salidas: [{ estado: 'agotado' }] }
      ];
    }
  };
  const bi = crearBI(deps);
  assert.equal(bi.ejecutar('salidas_pendientes'), 2);
});

// ---- preguntar ----------------------------------------------------------

test('bi: preguntar("cuántas capturas están pendientes de revisión") -> métrica y número correctos', () => {
  const bi = crearBI(depsBase());
  const r = bi.preguntar('cuántas capturas están pendientes de revisión');
  assert.equal(r.metrica, 'capturas_pendientes_revision');
  assert.equal(r.resultado, 1);
  assert.equal(r.fuente, 'catalogo');
  assert.deepEqual(r.filtros, {});
});

test('bi: preguntar("dame el precio del dólar") -> sin_metrica y resultado null (no inventa)', () => {
  const bi = crearBI(depsBase());
  const r = bi.preguntar('dame el precio del dólar');
  assert.equal(r.metrica, null);
  assert.equal(r.resultado, null);
  assert.equal(r.fuente, 'sin_metrica');
  assert.equal(r.mensaje, 'No puedo calcular eso');
});

test('bi: preguntar con filtro devuelve filtros normalizados y resultado filtrado', () => {
  const bi = crearBI(depsBase());
  const r = bi.preguntar('consumo por cuenta', { accountId: 'WX-000001' });
  assert.equal(r.metrica, 'consumo_por_cuenta');
  assert.deepEqual(r.filtros, { accountId: 'WX-000001' });
  assert.deepEqual(r.resultado, { 'WX-000001': 470 });
});

test('bi: preguntar resuelve otras métricas por palabras clave', () => {
  const bi = crearBI(depsBase());
  assert.equal(bi.preguntar('cuántos reclamos hay por canal').metrica, 'reclamos_por_canal');
  assert.equal(bi.preguntar('cuántos cargos se emitieron').metrica, 'cargos_emitidos');
  assert.equal(bi.preguntar('cuántas salidas pendientes hay en el outbox').metrica, 'salidas_pendientes');
  assert.equal(bi.preguntar('cuál es el consumo de m3').metrica, 'consumo_por_cuenta');
});

test('bi: el resultado de preguntar SIEMPRE proviene del catálogo', () => {
  const bi = crearBI(depsBase());
  const nombres = new Set(METRICAS.map((m) => m.nombre));
  for (const q of [
    'capturas pendientes',
    'reclamos por canal',
    'consumo por cuenta',
    'cargos emitidos',
    'salidas pendientes',
    'texto que no matchea nada 123'
  ]) {
    const r = bi.preguntar(q);
    if (r.fuente === 'catalogo') {
      assert.ok(nombres.has(r.metrica), 'metrica fuera del catálogo: ' + r.metrica);
    } else {
      assert.equal(r.fuente, 'sin_metrica');
      assert.equal(r.resultado, null);
    }
  }
});

// ---- ejecutar -----------------------------------------------------------

test('bi: ejecutar("no_existe") -> null', () => {
  const bi = crearBI(depsBase());
  assert.equal(bi.ejecutar('no_existe'), null);
});

test('bi: ejecutar tolera deps hostiles (ingesta.listar lanza) sin propagar', () => {
  const deps = depsBase();
  deps.ingesta = {
    cuentas: ['WX-000001'],
    listar() { throw new Error('backend caido'); }
  };
  const bi = crearBI(deps);
  // No debe lanzar: cada métrica atrapa y devuelve un valor vacío/cero.
  assert.equal(bi.ejecutar('capturas_pendientes_revision'), 0);
  assert.equal(bi.ejecutar('cargos_emitidos'), 0);
  assert.deepEqual(bi.ejecutar('consumo_por_cuenta'), {});
});

test('bi: metricas() devuelve nombre y descripcion de cada métrica', () => {
  const bi = crearBI(depsBase());
  const cat = bi.metricas();
  assert.equal(cat.length, METRICAS.length);
  for (const item of cat) {
    assert.equal(typeof item.nombre, 'string');
    assert.equal(typeof item.descripcion, 'string');
    assert.equal(item.calcular, undefined, 'no expone la función en el catálogo');
  }
});

// ---- seguridad: la pregunta no genera SQL/código -------------------------

test('bi: el módulo no usa eval ni new Function', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'bi.ts'), 'utf8');
  assert.ok(!/\beval\s*\(/.test(src), 'no debe usar eval');
  assert.ok(!/new\s+Function\s*\(/.test(src), 'no debe usar new Function');
});

test('bi: preguntar con texto raro/SQL no lanza y cae a sin_metrica', () => {
  const bi = crearBI(depsBase());
  const entradas = [
    '"; DROP TABLE lecturas; --',
    "' OR 1=1 --",
    '${process.exit(1)}',
    '`rm -rf /`',
    'no existe',
    'cargos emitidos; DELETE FROM casos',
    null,
    undefined,
    12345,
    { toString() { throw new Error('boom'); } }
  ];
  let indice = 0;
  for (const entrada of entradas) {
    indice += 1;
    let r;
    assert.doesNotThrow(() => { r = bi.preguntar(entrada); }, 'no debe lanzar con la entrada #' + indice);
    if (r.fuente === 'sin_metrica') {
      assert.equal(r.resultado, null);
    } else {
      assert.ok(METRICAS.some((m) => m.nombre === r.metrica));
    }
  }
});
