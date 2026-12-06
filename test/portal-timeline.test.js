'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { clientTimeline, initialCases, sampleCase, sortEvents } = require('../site/src/data.ts');

test('el caso de muestra intercala WhatsApp y SIP en el mismo hilo', () => {
  const shuffled = [...sampleCase.events].reverse();
  const ordered = sortEvents(shuffled);
  assert.deepEqual(ordered, sampleCase.events);
  assert.deepEqual(clientTimeline(shuffled), ordered);
  assert.deepEqual(ordered.map((event) => [event.channel, event.kind]), [
    ['whatsapp', 'case_opened'], ['sip', 'transcript'], ['whatsapp', 'message'],
  ]);
  assert.deepEqual(shuffled, [...ordered].reverse());

  const call = ordered[1];
  assert.deepEqual(call.turns.map((turn) => turn.speaker), ['agent', 'customer', 'agent', 'customer']);
  assert.ok(call.turns.every((turn) => turn.text.trim()));
  assert.ok(call.turns.every((turn, i) => i === 0 || turn.offsetSeconds > call.turns[i - 1].offsetSeconds));
  assert.ok(Date.parse(call.at) + call.turns.at(-1).offsetSeconds * 1000 < Date.parse(ordered[2].at));
  assert.ok(initialCases.every(({ caseId }) => caseId !== sampleCase.caseId));
});

test('la nota SIP anterior no es transcripcion y las notas siguen fuera de la vista cliente', () => {
  const legacy = initialCases.find((item) => item.accountId === sampleCase.accountId);
  const sip = legacy.events.find((event) => event.channel === 'sip');
  assert.equal(sip.kind, 'note');
  assert.equal('turns' in sip, false);
  assert.deepEqual(clientTimeline(legacy.events).map((event) => event.channel), ['whatsapp']);
});
