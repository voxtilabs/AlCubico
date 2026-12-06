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
