'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { crearIngesta } = require('../lib/ingesta.js');
const base = { accountId:'WX-1', captureId:'cap-1', takenAt:'2026-12-01T00:00:00.000Z', value:128, unit:'m3', evidence:{type:'photo',legible:true,hash:'h1'} };
test('ingesta: registra y es idempotente con contenido identico', () => {
  const ing = crearIngesta();
  const r1 = ing.registrar({...base});
  const r2 = ing.registrar({...base});
  assert.equal(r1.creado, true);
  assert.equal(r2.creado, false);
  assert.equal(r1.registro.readingId, r2.registro.readingId);
  assert.equal(ing.total(), 1);
});
test('ingesta: mismo captureId con contenido distinto -> conflicto', () => {
  const ing = crearIngesta();
  ing.registrar({...base});
  assert.throws(() => ing.registrar({...base, value:130}), e => e.code === 'conflicto');
});
test('ingesta: falta accountId o captureId -> invalido', () => {
  const ing = crearIngesta();
  assert.throws(() => ing.registrar({...base, accountId:''}), e => e.code === 'invalido');
  assert.throws(() => ing.registrar({...base, captureId:''}), e => e.code === 'invalido');
});
test('ingesta: obtener y listar ordenado', () => {
  const ing = crearIngesta();
  ing.registrar({...base, captureId:'c2', takenAt:'2026-12-02T00:00:00.000Z'});
  ing.registrar({...base, captureId:'c1', takenAt:'2026-11-01T00:00:00.000Z'});
  assert.ok(ing.obtener('WX-1','c1'));
  assert.equal(ing.listar('WX-1')[0].takenAt, '2026-11-01T00:00:00.000Z');
});

// ---- Regresiones (bugs encontrados por revisión adversarial) ----

test('regresion: readingId cumple el patron R-YYYYMM-NNNNNN del contrato', () => {
  const ing = crearIngesta();
  const r = ing.registrar({ ...base });
  assert.match(r.registro.readingId, /^R-\d{6}-\d{6}$/, 'formato R-YYYYMM-NNNNNN');
  assert.ok(r.registro.readingId.startsWith('R-202612-'), 'YYYYMM viene de takenAt en UTC');
});

test('regresion: readingId determinista (mismos accountId+captureId, mismo id)', () => {
  const ing1 = crearIngesta();
  const ing2 = crearIngesta();
  const r1 = ing1.registrar({ ...base });
  const r2 = ing2.registrar({ ...base });
  assert.equal(r1.registro.readingId, r2.registro.readingId);
});

test('regresion: clave sin colision de concatenacion (AB,C) vs (A,BC)', () => {
  const ing = crearIngesta();
  const r1 = ing.registrar({ ...base, accountId: 'AB', captureId: 'C', value: 100 });
  const r2 = ing.registrar({ ...base, accountId: 'A', captureId: 'BC', value: 200 });
  assert.notEqual(r1.registro.readingId, r2.registro.readingId, 'ids distintos, sin colision');
  assert.equal(ing.total(), 2);
  // Y el conflicto se detecta contra la clave correcta:
  assert.throws(
    () => ing.registrar({ ...base, accountId: 'AB', captureId: 'C', value: 150 }),
    e => e.code === 'conflicto'
  );
});

test('regresion: ingesta valida value entero >= 0 -> invalido si no', () => {
  const ing = crearIngesta();
  assert.throws(() => ing.registrar({ ...base, value: 12.5 }), e => e.code === 'invalido');
  assert.throws(() => ing.registrar({ ...base, value: -3 }), e => e.code === 'invalido');
  assert.throws(() => ing.registrar({ ...base, value: '128' }), e => e.code === 'invalido');
  assert.equal(ing.total(), 0);
});

test('regresion: ingesta valida unit === m3 -> invalido si no', () => {
  const ing = crearIngesta();
  assert.throws(() => ing.registrar({ ...base, unit: 'galones' }), e => e.code === 'invalido');
  assert.throws(() => ing.registrar({ ...base, unit: undefined }), e => e.code === 'invalido');
  assert.equal(ing.total(), 0);
});

test('regresion: ingesta exige evidence -> invalido si falta', () => {
  const ing = crearIngesta();
  const { evidence, ...sinEvidence } = base;
  assert.throws(() => ing.registrar(sinEvidence), e => e.code === 'invalido');
  assert.equal(ing.total(), 0);
});

test('regresion: takenAt normalizado a UTC ISO antes de comparar (sin conflicto por formato)', () => {
  const ing = crearIngesta();
  const r1 = ing.registrar({ ...base, takenAt: '2026-12-01T00:00:00.000Z' });
  // Misma fecha en offset +01:00 = 2026-12-01T00:00:00Z; antes lanzaba conflicto.
  const r2 = ing.registrar({ ...base, takenAt: '2026-12-01T01:00:00+01:00' });
  assert.equal(r2.creado, false, 'misma fecha en otro formato NO es conflicto');
  assert.equal(r1.registro.readingId, r2.registro.readingId);
});

test('regresion: takenAt invalido -> error invalido', () => {
  const ing = crearIngesta();
  assert.throws(() => ing.registrar({ ...base, takenAt: 'no-es-fecha' }), e => e.code === 'invalido');
  assert.equal(ing.total(), 0);
});

test('regresion: contenido realmente distinto sigue siendo conflicto', () => {
  const ing = crearIngesta();
  ing.registrar({ ...base });
  assert.throws(
    () => ing.registrar({ ...base, takenAt: '2026-12-02T00:00:00.000Z' }),
    e => e.code === 'conflicto'
  );
});
