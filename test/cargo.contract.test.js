'use strict';

/**
 * Regresión: consistencia entre lib/cargo.js y contracts/openapi.yaml.
 * La lib debe cumplir el contrato (monto CLP entero, cargoId
 * CARGO-YYYYMM-NNNNNN) y el enum de razones debe cubrir lo que devuelve.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { calcularCargo } = require('../lib/cargo.js');

const openapi = fs.readFileSync(path.join(__dirname, '..', 'contracts', 'openapi.yaml'), 'utf8');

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

test('regresion: openapi declara el enum completo de razones de conflicto', () => {
  const enumBlock = /reason:\n\s+type: string\n\s+enum:\n((?:\s+-\s+\w+\n)+)/.exec(openapi);
  assert.ok(enumBlock, 'CargoConflict debe declarar enum de reason');
  const reasons = enumBlock[1].match(/-\s+(\w+)/g).map(s => s.replace(/-\s+/, ''));
  for (const r of ['revision', 'retroceso', 'cuenta_distinta', 'no_consecutivas', 'tarifa_invalida', 'lectura_invalida']) {
    assert.ok(reasons.includes(r), `el enum del contrato debe incluir '${r}'`);
  }
});

test('regresion: openapi declara el patron del cargoId de la lib', () => {
  assert.ok(openapi.includes("pattern: '^CARGO-[0-9]{6}-[0-9]{6}$'"), 'Cargo.cargoId necesita el pattern CARGO-YYYYMM-NNNNNN');
});

test('regresion: todo ok:true de la lib cumple el schema Cargo del contrato', () => {
  const r = calcularCargo(L(120, true, 'R1', 'WX-1', '2026-11-01T00:00:00.000Z'), L(128, true, 'R2', 'WX-1', '2026-12-01T00:00:00.000Z'), 10.55);
  assert.equal(r.ok, true);
  // periodo: YYYY-MM
  assert.match(r.periodo, /^\d{4}-\d{2}$/);
  // monto: CLP enteros, >= 0
  assert.equal(Number.isInteger(r.monto), true);
  assert.ok(r.monto >= 0);
  // cargoId: CARGO-YYYYMM-NNNNNN y YYYYMM coherente con el periodo
  assert.match(r.cargoId, /^CARGO-\d{6}-\d{6}$/);
  assert.equal(r.cargoId.slice('CARGO-'.length, 'CARGO-'.length + 6), r.periodo.replace('-', ''));
});

test('regresion: toda razon que devuelve la lib esta en el enum del contrato', () => {
  const enumBlock = /reason:\n\s+type: string\n\s+enum:\n((?:\s+-\s+\w+\n)+)/.exec(openapi);
  const contractReasons = enumBlock[1].match(/-\s+(\w+)/g).map(s => s.replace(/-\s+/, ''));
  const casos = [
    [null, null, 10, 'revision'], // sin lecturas
    [L(120, false, 'R1', 'WX-1', '2026-11-01T00:00:00.000Z'), L(128, true, 'R2', 'WX-1', '2026-12-01T00:00:00.000Z'), 10, 'revision'],
    [L(128, true, 'R1', 'WX-1', '2026-12-01T00:00:00.000Z'), L(120, true, 'R2', 'WX-1', '2027-01-01T00:00:00.000Z'), 10, 'retroceso'],
    [L(120, true, 'R1', 'WX-1', '2026-11-01T00:00:00.000Z'), L(128, true, 'R2', 'WX-2', '2026-12-01T00:00:00.000Z'), 10, 'cuenta_distinta'],
    [L(120, true, 'R1', 'WX-1', '2026-12-01T00:00:00.000Z'), L(128, true, 'R2', 'WX-1', '2026-12-01T00:00:00.000Z'), 10, 'no_consecutivas'],
    [L(120, true, 'R1', 'WX-1', '2026-11-01T00:00:00.000Z'), L(128, true, 'R2', 'WX-1', '2026-12-01T00:00:00.000Z'), undefined, 'tarifa_invalida'],
    [L(120.5, true, 'R1', 'WX-1', '2026-11-01T00:00:00.000Z'), L(128, true, 'R2', 'WX-1', '2026-12-01T00:00:00.000Z'), 10, 'lectura_invalida'],
  ];
  for (const [a, b, tarifa, razon] of casos) {
    const r = calcularCargo(a, b, tarifa);
    assert.equal(r.ok, false);
    assert.equal(r.razon, razon);
    assert.ok(contractReasons.includes(r.razon), `la lib devuelve '${r.razon}' y el contrato la declara`);
  }
});
