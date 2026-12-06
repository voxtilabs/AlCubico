'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { calcularCargo, periodoDe } = require('../lib/cargo.js');

function L(value, legible, id, accountId = 'WX-000001', takenAt = '2026-12-01T00:00:00.000Z') {
  return {
    readingId: id,
    accountId,
    takenAt,
    value,
    unit: 'm3',
    evidence: { type: 'photo', legible, hash: 'h' + value },
  };
}

const NOV = '2026-11-01T00:00:00.000Z';
const DIC = '2026-12-01T00:00:00.000Z';
const ENE = '2027-01-01T00:00:00.000Z';

test('cargo: dos lecturas legibles dan consumo y monto', () => {
  const r = calcularCargo(L(120, true, 'R1', 'WX-1', NOV), L(128, true, 'R2', 'WX-1', DIC), 10);
  assert.equal(r.ok, true);
  assert.equal(r.consumoM3, 8);
  assert.equal(r.monto, 80);
  assert.equal(r.periodo, '2026-12');
});

test('cargo: es idempotente (mismo periodo devuelve el mismo cargoId)', () => {
  const a = L(120, true, 'R1', 'WX-1', NOV);
  const b = L(128, true, 'R2', 'WX-1', DIC);
  const r1 = calcularCargo(a, b, 10);
  const r2 = calcularCargo(a, b, 10);
  assert.equal(r1.cargoId, r2.cargoId);
});

test('cargo: lectura ilegible -> revision, sin cobro', () => {
  const r = calcularCargo(L(120, true, 'R1', 'WX-1', NOV), L(128, false, 'R2', 'WX-1', DIC), 10);
  assert.equal(r.ok, false);
  assert.equal(r.razon, 'revision');
});

test('cargo: retroceso (valor menor con fecha posterior) -> error', () => {
  const r = calcularCargo(L(128, true, 'R2', 'WX-1', DIC), L(120, true, 'R3', 'WX-1', ENE), 10);
  assert.equal(r.ok, false);
  assert.equal(r.razon, 'retroceso');
});

test('cargo: cuentas distintas -> error', () => {
  const r = calcularCargo(L(120, true, 'R1', 'WX-1', NOV), L(128, true, 'R2', 'WX-2', DIC), 10);
  assert.equal(r.ok, false);
  assert.equal(r.razon, 'cuenta_distinta');
});

test('cargo: lecturas no consecutivas (misma fecha) -> error', () => {
  const r = calcularCargo(L(120, true, 'R1', 'WX-1', DIC), L(128, true, 'R2', 'WX-1', DIC), 10);
  assert.equal(r.ok, false);
  assert.equal(r.razon, 'no_consecutivas');
});

test('cargo: consumo cero es cargo valido de monto 0', () => {
  const r = calcularCargo(L(120, true, 'R1', 'WX-1', NOV), L(120, true, 'R2', 'WX-1', DIC), 10);
  assert.equal(r.ok, true);
  assert.equal(r.consumoM3, 0);
  assert.equal(r.monto, 0);
});

test('cargo: periodoDe usa el mes de takenAt', () => {
  assert.equal(periodoDe(L(1, true, 'x', 'WX-1', '2026-12-15T10:00:00.000Z')), '2026-12');
});

test('cargo: tools de Mistral tienen shape de function-calling', () => {
  const tools = require('../contracts/mistral-tools.json');
  assert.ok(Array.isArray(tools) && tools.length === 4);
  for (const t of tools) {
    assert.equal(t.type, 'function');
    const p = t.function.parameters;
    assert.equal(p.type, 'object');
    for (const req of p.required) {
      assert.ok(req in p.properties, `required '${req}' no esta en properties de ${t.function.name}`);
    }
  }
});
