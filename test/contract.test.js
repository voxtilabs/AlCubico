'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { validateReading, isBillingBlocked } = require('../lib/validate.js');
const fixtures = require('../fixtures/index.json');

// El contrato (fixtures/index.json) declara validación esperada; este test la verifica.

test('contract: fixtures declarados cumplen los casos esperados', () => {
  assert.ok(Array.isArray(fixtures.validationTests) && fixtures.validationTests.length > 0);
  for (const t of fixtures.validationTests) {
    const current = fixtures.readings.find((r) => r.readingId === t.readingId);
    const previous = t.previous
      ? fixtures.readings.find((r) => r.readingId === t.previous)
      : null;
    assert.ok(current, `lectura inexistente: ${t.readingId}`);

    const r = validateReading(current, previous);
    assert.deepEqual(
      {
        valid: r.valid,
        reason: r.reason,
        billingBlocked: r.billingBlocked,
        suspicious: r.suspicious,
      },
      t.expect,
      `caso ${t.id} (${t.description})`,
    );
  }
});

test('contract: los ids de fixtures son unicos y bien formados', () => {
  const accountIds = fixtures.accounts.map((a) => a.accountId);
  assert.equal(new Set(accountIds).size, accountIds.length);
  for (const a of fixtures.accounts) {
    assert.match(a.accountId, /^WX-\d{6}$/);
    assert.match(a.whatsapp, /^\+58\d{10,12}$/);
    assert.match(a.sip, /^10\d{2}$/);
  }
  const readingIds = fixtures.readings.map((r) => r.readingId);
  assert.equal(new Set(readingIds).size, readingIds.length);
  const caseIds = fixtures.cases.map((c) => c.caseId);
  assert.equal(new Set(caseIds).size, caseIds.length);
});

test('contract: cada lectura/caso referencia una cuenta existente', () => {
  const ids = new Set(fixtures.accounts.map((a) => a.accountId));
  for (const r of fixtures.readings) {
    assert.ok(ids.has(r.accountId), `cuenta inexistente: ${r.accountId}`);
  }
  for (const c of fixtures.cases) {
    assert.ok(ids.has(c.accountId), `cuenta inexistente: ${c.accountId}`);
    for (const e of c.events || []) {
      assert.ok(['whatsapp', 'sip', 'web', 'internal'].includes(e.channel), `canal invalido: ${e.channel}`);
    }
  }
});

test('contract: cuenta WX-000002 con lectura ilegible y caso abierto esta bloqueada', () => {
  const account = 'WX-000002';
  const readings = fixtures.readings
    .filter((r) => r.accountId === account)
    .sort((a, b) => a.takenAt.localeCompare(b.takenAt));
  const cases = fixtures.cases.filter((c) => c.accountId === account);
  assert.equal(isBillingBlocked(readings, cases), true);
});
