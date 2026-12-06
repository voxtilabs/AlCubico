'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizarWhatsApp, normalizarSIP, crearDedupe } = require('../lib/canales.js');
test('canales: WhatsApp entrante produce evento canonico', () => {
  const e = normalizarWhatsApp({event:'message.inbound', data:{messageId:'m1', conversationId:'th1', from:'+580000000001', text:'no veo mi lectura', timestamp:'2026-12-02T11:00:00.000Z'}});
  assert.equal(e.canal, 'whatsapp');
  assert.equal(e.eventId, 'm1');
  assert.equal(e.texto, 'no veo mi lectura');
});
test('canales: WhatsApp basura -> null', () => {
  assert.equal(normalizarWhatsApp({}), null);
  assert.equal(normalizarWhatsApp(null), null);
});
test('canales: SIP solo entrante valido', () => {
  const e = normalizarSIP({type:'call', callId:'c9', sip:'1001', transcript:'hola', startedAt:'2026-12-02T11:05:00.000Z', direction:'inbound'});
  assert.equal(e.canal, 'sip');
  assert.equal(normalizarSIP({type:'call', callId:'c9', sip:'1001', transcript:'x', startedAt:'2026-12-02T11:05:00.000Z', direction:'outbound'}), null);
});
test('canales: dedupe recuerda eventos vistos', () => {
  const d = crearDedupe();
  assert.equal(d.visto('ev1'), false);
  assert.equal(d.visto('ev1'), true);
});
