'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { validateReading, isBillingBlocked, isReadingShapeOk, DEFAULT_MAX_JUMP } = require('../lib/validate.js');
const fixtures = require('../fixtures/index.json');

const byId = (id) => fixtures.readings.find((r) => r.readingId === id);

function reading(over = {}) {
  return {
    readingId: 'R-202612-999999',
    accountId: 'WX-000001',
    takenAt: '2026-12-01T10:00:00.000Z',
    value: 10,
    unit: 'm3',
    evidence: { type: 'photo', legible: true, hash: '00' },
    source: 'meter_reader',
    ...over,
  };
}

test('V1: valor negativo o no entero es invalido', () => {
  assert.equal(validateReading(reading({ value: -5 }), null).valid, false);
  assert.equal(validateReading(reading({ value: 1.5 }), null).valid, false);
  assert.equal(validateReading(reading({ value: 'x' }), null).valid, false);
  assert.equal(validateReading(null, null).valid, false);
});

test('V1: valor entero positivo es valido', () => {
  const r = validateReading(reading({ value: 0 }), null);
  assert.equal(r.valid, true);
  assert.equal(r.reason, null);
});

test('V2: retroceso (menor que la previa) es invalido', () => {
  const prev = reading({ value: 100 });
  const r = validateReading(reading({ value: 90 }), prev);
  assert.equal(r.valid, false);
  assert.equal(r.reason, 'retroceso');
  assert.equal(r.billingBlocked, false);
});

test('V2: avance igual o mayor es valido', () => {
  assert.equal(validateReading(reading({ value: 100 }), reading({ value: 100 })).valid, true);
  assert.equal(validateReading(reading({ value: 101 }), reading({ value: 100 })).valid, true);
});

test('V3: cero como primera lectura es valido (medidor nuevo)', () => {
  const r = validateReading(reading({ value: 0 }), null);
  assert.equal(r.valid, true);
  assert.equal(r.reason, null);
});

test('V3: cero posterior a lectura positiva es invalido', () => {
  const r = validateReading(reading({ value: 0 }), reading({ value: 50 }));
  assert.equal(r.valid, false);
  assert.equal(r.reason, 'cero_posterior');
});

test('V3: cero posterior a cero es valido (sin consumo)', () => {
  const r = validateReading(reading({ value: 0 }), reading({ value: 0 }));
  assert.equal(r.valid, true);
});

test('V4: ilegible es lectura valida pero bloquea el cargo', () => {
  const r = validateReading(
    reading({ value: 20, evidence: { type: 'photo', legible: false, hash: '00' } }),
    reading({ value: 10 }),
  );
  assert.equal(r.valid, true);
  assert.equal(r.reason, null);
  assert.equal(r.billingBlocked, true);
});

test('V4: legible no bloquea el cargo', () => {
  const r = validateReading(reading({ value: 20 }), reading({ value: 10 }));
  assert.equal(r.billingBlocked, false);
});

test('V5: salto sobre umbral marca sospechosa sin invalidar', () => {
  const r = validateReading(reading({ value: 5000 }), reading({ value: 10 }));
  assert.equal(r.valid, true);
  assert.equal(r.suspicious, true);
});

test('V5: salto bajo el umbral no es sospechosa', () => {
  const r = validateReading(reading({ value: DEFAULT_MAX_JUMP }), reading({ value: 0 }));
  assert.equal(r.suspicious, false);
});

test('V5: umbral configurable', () => {
  const r = validateReading(reading({ value: 150 }), reading({ value: 0 }), { maxJump: 100 });
  assert.equal(r.suspicious, true);
});

test('isBillingBlocked: ultima lectura ilegible bloquea', () => {
  const readings = [
    reading({ takenAt: '2026-12-01T10:00:00.000Z', value: 10 }),
    reading({ takenAt: '2026-12-15T10:00:00.000Z', value: 15, evidence: { type: 'photo', legible: false, hash: '00' } }),
  ];
  assert.equal(isBillingBlocked(readings, []), true);
});

test('isBillingBlocked: lectura legible posterior desbloquea el caso abierto', () => {
  const readings = [
    reading({ takenAt: '2026-12-01T10:00:00.000Z', value: 10, evidence: { type: 'photo', legible: false, hash: '00' } }),
    reading({ takenAt: '2026-12-05T10:00:00.000Z', value: 15 }),
  ];
  const cases = [{
    caseId: 'C-202612-000009',
    accountId: 'WX-000001',
    subject: 'Lectura ilegible',
    status: 'open',
    billingBlocked: true,
    events: [{ at: '2026-12-02T11:00:00.000Z', channel: 'whatsapp', actor: 'customer', kind: 'case_opened', note: 'x' }],
  }];
  assert.equal(isBillingBlocked(readings, cases), false);
});

test('isBillingBlocked: sin lecturas, caso abierto con bloqueo', () => {
  const cases = [{ billingBlocked: true, status: 'open', events: [] }];
  assert.equal(isBillingBlocked([], cases), true);
});

test('isBillingBlocked: sin lecturas ni casos no bloquea', () => {
  assert.equal(isBillingBlocked([], []), false);
});

test('isReadingShapeOk: fixtures cumplen la forma del contrato', () => {
  for (const r of fixtures.readings) {
    assert.equal(isReadingShapeOk(r), true, `shape invalido: ${r.readingId}`);
  }
});
