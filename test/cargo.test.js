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

// ---- Regresiones (bugs encontrados por revisión adversarial) ----

test('regresion: cargo sin cache en memoria - cambiar tarifa cambia monto y cargoId', () => {
  const a = L(120, true, 'R1', 'WX-1', NOV);
  const b = L(128, true, 'R2', 'WX-1', DIC);
  const r1 = calcularCargo(a, b, 10);
  const r2 = calcularCargo(a, b, 25);
  // Sin la cache vieja, el segundo cálculo refleja la nueva tarifa.
  assert.equal(r2.ok, true);
  assert.equal(r2.monto, 200);
  assert.notEqual(r1.cargoId, r2.cargoId, 'distinta tarifa debe dar distinto cargoId');
});

test('regresion: cargo sin cache - cambiar lectura anterior recalcula', () => {
  const b = L(128, true, 'R2', 'WX-1', DIC);
  const r1 = calcularCargo(L(120, true, 'R1', 'WX-1', NOV), b, 10);
  const r2 = calcularCargo(L(125, true, 'R0', 'WX-1', NOV), b, 10);
  assert.equal(r1.consumoM3, 8);
  assert.equal(r2.consumoM3, 3);
  assert.notEqual(r1.cargoId, r2.cargoId);
});

test('regresion: cargo determinista - misma entrada, mismo cargoId', () => {
  const a = L(120, true, 'R1', 'WX-1', NOV);
  const b = L(128, true, 'R2', 'WX-1', DIC);
  const r1 = calcularCargo(a, b, 10);
  const r2 = calcularCargo(a, b, 10);
  assert.deepEqual(r1, r2);
  assert.equal(r1.cargoId, r2.cargoId);
});

test('regresion: tarifa undefined -> tarifa_invalida (antes monto null con ok true)', () => {
  const r = calcularCargo(L(120, true, 'R1', 'WX-1', NOV), L(128, true, 'R2', 'WX-1', DIC), undefined);
  assert.equal(r.ok, false);
  assert.equal(r.razon, 'tarifa_invalida');
  assert.equal(r.monto, undefined);
});

test('regresion: tarifa negativa -> tarifa_invalida (antes monto negativo)', () => {
  const r = calcularCargo(L(120, true, 'R1', 'WX-1', NOV), L(128, true, 'R2', 'WX-1', DIC), -5);
  assert.equal(r.ok, false);
  assert.equal(r.razon, 'tarifa_invalida');
});

test('regresion: tarifa NaN/Infinity -> tarifa_invalida', () => {
  const a = L(120, true, 'R1', 'WX-1', NOV);
  const b = L(128, true, 'R2', 'WX-1', DIC);
  assert.equal(calcularCargo(a, b, NaN).razon, 'tarifa_invalida');
  assert.equal(calcularCargo(a, b, Infinity).razon, 'tarifa_invalida');
});

test('regresion: value no entero -> lectura_invalida (antes se cobraba igual)', () => {
  const r = calcularCargo(L(120.5, true, 'R1', 'WX-1', NOV), L(128, true, 'R2', 'WX-1', DIC), 10);
  assert.equal(r.ok, false);
  assert.equal(r.razon, 'lectura_invalida');
});

test('regresion: unit distinto de m3 -> lectura_invalida', () => {
  const b = L(128, true, 'R2', 'WX-1', DIC);
  const r = calcularCargo(L(120, true, 'R1', 'WX-1', NOV), { ...b, unit: 'litros' }, 10);
  assert.equal(r.ok, false);
  assert.equal(r.razon, 'lectura_invalida');
});

test('regresion: value negativo en la anterior -> lectura_invalida', () => {
  const r = calcularCargo(L(-1, true, 'R1', 'WX-1', NOV), L(128, true, 'R2', 'WX-1', DIC), 10);
  assert.equal(r.ok, false);
  assert.equal(r.razon, 'lectura_invalida');
});

test('regresion: monto entero CLP y cargoId con formato del contrato', () => {
  const r = calcularCargo(L(120, true, 'R1', 'WX-1', NOV), L(128, true, 'R2', 'WX-1', DIC), 10);
  assert.equal(Number.isInteger(r.monto), true, 'monto debe ser entero CLP');
  assert.match(r.cargoId, /^CARGO-\d{6}-\d{6}$/, 'cargoId debe cumplir CARGO-YYYYMM-NNNNNN');
  // periodo 2026-12 -> 202612 en el id
  assert.ok(r.cargoId.startsWith('CARGO-202612-'), 'el YYYYMM del cargoId debe salir del periodo');
});

test('regresion: monto entero CLP con redondeo (antes tenia decimales)', () => {
  // 8 m3 * 10.5 = 84 exacto; 7 m3 * 10.55 = 73.85 -> 74 CLP
  const r = calcularCargo(L(100, true, 'R1', 'WX-1', NOV), L(107, true, 'R2', 'WX-1', DIC), 10.55);
  assert.equal(r.monto, 74);
  assert.equal(Number.isInteger(r.monto), true);
});

test('regresion: reintroducir la cache de cargo rompe este test', () => {
  // Si alguien vuelve a cachear por (accountId|periodo|valueActual), la segunda
  // llamada con OTRA tarifa devolvería el resultado viejo (monto/cargoId
  // inconsistentes con la tarifa usada). Este test lo detecta.
  const a = L(120, true, 'R1', 'WX-1', NOV);
  const b = L(128, true, 'R2', 'WX-1', DIC);
  const r10 = calcularCargo(a, b, 10);
  const r25 = calcularCargo(a, b, 25);
  const r10b = calcularCargo(a, b, 10);
  assert.equal(r25.monto, 200, 'monto debe seguir la tarifa de ESTA llamada');
  assert.equal(r25.cargoId, r25.cargoId);
  assert.equal(r10b.monto, r10.monto, 'vuelta a la tarifa original recalcula (sin cache)');
  assert.deepEqual(r10, r10b, 'misma entrada debe reproducir el mismo resultado completo');
  // Y ninguno de los dos resultados puede ser el objeto del otro.
  assert.notDeepEqual(r10, r25);
});
