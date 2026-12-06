'use strict';

/**
 * Tests de lib/firma.js — verificación de webhooks de Zernio.
 * Patrón reciclado de IAxTi: HMAC-SHA256 hex-64 del cuerpo CRUDO, sin
 * timestamp; dedupe por X-Zernio-Event-Id; comparación de tiempo constante.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const { verificarFirmaZernio, extraerEventoId } = require('../lib/firma.ts');

const SECRETO = 's3cr3t0-de-prueba';

function firmar(rawBody, secret) {
  return crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
}

const CUERPO = JSON.stringify({ event: 'message.inbound', data: { messageId: 'm1' } });

test('firma: firma valida -> true', () => {
  const headers = { 'X-Zernio-Signature': firmar(CUERPO, SECRETO) };
  assert.equal(verificarFirmaZernio(headers, CUERPO, SECRETO), true);
});

test('firma: body alterado -> false', () => {
  const headers = { 'X-Zernio-Signature': firmar(CUERPO, SECRETO) };
  assert.equal(verificarFirmaZernio(headers, CUERPO + ' ', SECRETO), false);
});

test('firma: secreto distinto -> false', () => {
  const headers = { 'X-Zernio-Signature': firmar(CUERPO, SECRETO) };
  assert.equal(verificarFirmaZernio(headers, CUERPO, 'otro-secreto'), false);
});

test('firma: sin secreto -> false', () => {
  const headers = { 'X-Zernio-Signature': firmar(CUERPO, SECRETO) };
  assert.equal(verificarFirmaZernio(headers, CUERPO, ''), false);
  assert.equal(verificarFirmaZernio(headers, CUERPO, undefined), false);
});

test('firma: sin cabecera -> false', () => {
  assert.equal(verificarFirmaZernio({}, CUERPO, SECRETO), false);
});

test('firma: solo X-Late-Signature (nombre viejo) -> false', () => {
  const headers = { 'X-Late-Signature': firmar(CUERPO, SECRETO) };
  assert.equal(verificarFirmaZernio(headers, CUERPO, SECRETO), false);
});

test('firma: cabecera hex corta -> false', () => {
  const headers = { 'X-Zernio-Signature': 'abc123' };
  assert.equal(verificarFirmaZernio(headers, CUERPO, SECRETO), false);
});

test('firma: cabecera no-hex -> false', () => {
  const noHex = 'z'.repeat(64);
  const headers = { 'X-Zernio-Signature': noHex };
  assert.equal(verificarFirmaZernio(headers, CUERPO, SECRETO), false);
});

test('firma: largos distintos NO lanzan excepcion (false)', () => {
  // 63 chars: hex valido por forma pero mas corto que el digest.
  const corta = firmar(CUERPO, SECRETO).slice(0, 63);
  assert.equal(verificarFirmaZernio({ 'X-Zernio-Signature': corta }, CUERPO, SECRETO), false);
  // 64 chars no-hex ya cubierto, pero forzamos el borde de timingSafeEqual:
  const distinto = 'a'.repeat(64);
  assert.doesNotThrow(() => verificarFirmaZernio({ 'X-Zernio-Signature': distinto }, CUERPO, SECRETO));
  assert.equal(verificarFirmaZernio({ 'X-Zernio-Signature': distinto }, CUERPO, SECRETO), false);
});

test('firma: headers en mayusculas/minusculas funcionan igual', () => {
  const hex = firmar(CUERPO, SECRETO);
  assert.equal(verificarFirmaZernio({ 'X-ZERNIO-SIGNATURE': hex }, CUERPO, SECRETO), true);
  assert.equal(verificarFirmaZernio({ 'x-zernio-signature': hex }, CUERPO, SECRETO), true);
  assert.equal(verificarFirmaZernio({ 'X-Zernio-Signature': hex }, CUERPO, SECRETO), true);
});

test('firma: rawBody Buffer se firma byte a byte', () => {
  const buf = Buffer.from(CUERPO, 'utf8');
  const headers = { 'X-Zernio-Signature': firmar(buf, SECRETO) };
  assert.equal(verificarFirmaZernio(headers, buf, SECRETO), true);
});

test('firma: headers como Map y como Headers (WHATWG) funcionan', () => {
  const hex = firmar(CUERPO, SECRETO);
  const map = new Map([['X-Zernio-Signature', hex]]);
  assert.equal(verificarFirmaZernio(map, CUERPO, SECRETO), true);

  if (typeof Headers === 'function') {
    const h = new Headers();
    h.set('X-Zernio-Signature', hex);
    assert.equal(verificarFirmaZernio(h, CUERPO, SECRETO), true);
  }
});

test('firma: rawBody invalido (no string/Buffer) -> false', () => {
  const headers = { 'X-Zernio-Signature': firmar(CUERPO, SECRETO) };
  assert.equal(verificarFirmaZernio(headers, null, SECRETO), false);
  assert.equal(verificarFirmaZernio(headers, 123, SECRETO), false);
});

// ---- extraerEventoId ---------------------------------------------------

test('extraerEventoId: devuelve el valor con cualquier capitalizacion', () => {
  assert.equal(extraerEventoId({ 'X-Zernio-Event-Id': 'evt-1' }), 'evt-1');
  assert.equal(extraerEventoId({ 'x-zernio-event-id': 'evt-2' }), 'evt-2');
  assert.equal(extraerEventoId({ 'X-ZERNIO-EVENT-ID': 'evt-3' }), 'evt-3');
});

test('extraerEventoId: sin cabecera -> null', () => {
  assert.equal(extraerEventoId({}), null);
  assert.equal(extraerEventoId({ 'X-Late-Signature': 'x' }), null);
  assert.equal(extraerEventoId(null), null);
  assert.equal(extraerEventoId({ 'X-Zernio-Event-Id': '' }), null);
});
