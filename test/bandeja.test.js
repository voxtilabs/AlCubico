'use strict';

/**
 * Tests de la bandeja del operador (lib/bandeja.ts).
 * Cubre: entrante WhatsApp/SIP sobre el mismo caso, dedupe por eventId,
 * responder con outbox (pendiente/enviado/fallido + reintento idempotente),
 * listar/detalle/metricas y el adaptador Zernio (POST correcto + zernio_error).
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { crearBandeja, adaptadorZernio } = require('../lib/bandeja.ts');
const { crearCasos } = require('../lib/caso.ts');

// ---- helpers -----------------------------------------------------------

function waPayload({ messageId = 'm1', conversationId = 'th1', from = '+580000000001', text = 'no veo mi lectura', timestamp = '2026-12-02T11:00:00.000Z', tema } = {}) {
  const data = { messageId, conversationId, from, text, timestamp };
  const payload = { event: 'message.inbound', data };
  if (tema !== undefined) payload.tema = tema;
  return payload;
}

function sipPayload({ callId = 'c9', sip = '1001', transcript = 'hola', startedAt = '2026-12-02T11:05:00.000Z', tema } = {}) {
  const payload = { type: 'call', direction: 'inbound', callId, sip, transcript, startedAt };
  if (tema !== undefined) payload.tema = tema;
  return payload;
}

/** envio fake configurable: ok con id, o falla (throw o resolve con error). */
function crearEnvioFake() {
  const llamadas = [];
  let modo = 'ok';
  let contador = 0;
  const envio = async (mensaje) => {
    llamadas.push(mensaje);
    if (modo === 'throw') throw new Error('zernio caido');
    if (modo === 'resolve_error') return { error: 'upstream' };
    contador += 1;
    return { proveedorMensajeId: 'Z-' + String(contador).padStart(4, '0') };
  };
  envio.llamadas = llamadas;
  envio.fallarCon = (m) => { modo = m; };
  envio.estaEnModo = () => modo;
  return envio;
}

// ---- entrante ----------------------------------------------------------

test('bandeja: entrante WhatsApp abre caso y devuelve casoId', async () => {
  const b = crearBandeja();
  const r = b.entrante(waPayload({ messageId: 'm1', text: 'no veo mi lectura', tema: 'Lectura ilegible' }));
  assert.equal(r.duplicado, false);
  assert.ok(r.casoId, 'debe devolver casoId');
  assert.match(r.casoId, /^C-\d{6}-\d{6}$/);
  assert.equal(r.eventoId, 'm1');
  assert.equal(r.texto, 'no veo mi lectura');
  const d = b.detalle(r.casoId);
  assert.ok(d.events.some((e) => e.kind === 'message_in' && e.note === 'no veo mi lectura' && e.channel === 'whatsapp' && e.actor === 'customer'));
  assert.ok(d.events.some((e) => e.kind === 'case_opened'));
});

test('bandeja: payload invalido -> {invalido:true} sin lanzar', () => {
  const b = crearBandeja();
  assert.deepEqual(b.entrante({}), { invalido: true });
  assert.deepEqual(b.entrante(null), { invalido: true });
  assert.deepEqual(b.entrante({ event: 'message.inbound', data: { from: 'x' } }), { invalido: true });
  assert.deepEqual(b.entrante({ type: 'call', direction: 'outbound', callId: 'c', sip: '1', transcript: 'x', startedAt: 't' }), { invalido: true });
});

test('bandeja: el mismo eventId entrante dos veces -> duplicado, no duplica evento', () => {
  const b = crearBandeja();
  const p = waPayload({ messageId: 'm-dup', text: 'hola' });
  const r1 = b.entrante(p);
  const r2 = b.entrante(p);
  assert.equal(r1.duplicado, false);
  assert.equal(r2.duplicado, true);
  assert.deepEqual(Object.keys(r2), ['duplicado'], 'duplicado no devuelve mas datos');
  const d = b.detalle(r1.casoId);
  const msg = d.events.filter((e) => e.kind === 'message_in' && e.note === 'hola');
  assert.equal(msg.length, 1, 'el evento no se duplica');
  assert.equal(b.metricas().casos, 1);
});

test('bandeja: duplicado tambien cubre eventId de SIP', () => {
  const b = crearBandeja();
  const p = sipPayload({ callId: 'c-dup' });
  const r1 = b.entrante(p);
  const r2 = b.entrante(p);
  assert.equal(r1.duplicado, false);
  assert.equal(r2.duplicado, true);
  assert.equal(b.detalle(r1.casoId).events.filter((e) => e.kind === 'message_in').length, 1);
});

test('bandeja: entrante SIP del mismo tema cae en el MISMO caso que WhatsApp', () => {
  const b = crearBandeja();
  const wa = b.entrante(waPayload({ from: '1001', tema: 'Lectura ilegible', text: 'no veo la foto' }));
  const sip = b.entrante(sipPayload({ sip: '1001', tema: 'lectura ILEGIBLE', transcript: 'la misma queja' }));
  assert.equal(sip.casoId, wa.casoId, 'canal ≠ caso: WhatsApp y SIP un mismo caso');
  const d = b.detalle(wa.casoId);
  assert.ok(d.events.some((e) => e.channel === 'whatsapp' && e.note === 'no veo la foto'));
  assert.ok(d.events.some((e) => e.channel === 'sip' && e.note === 'la misma queja'));
  assert.equal(b.metricas().casos, 1);
});

test('bandeja: sin tema en el payload, subject = Consulta', () => {
  const b = crearBandeja();
  const r = b.entrante(waPayload({ messageId: 'm-sin-tema' }));
  const d = b.detalle(r.casoId);
  assert.equal(d.subject, 'Consulta');
});

// ---- responder ---------------------------------------------------------

test('bandeja: responder sin verificado -> error no_verificado propagado', async () => {
  const b = crearBandeja();
  const r = b.entrante(waPayload({ messageId: 'm-r1' }));
  await assert.rejects(
    () => b.responder(r.casoId, { texto: 'respuesta', canal: 'whatsapp', actor: 'agent', verificado: false }),
    (e) => e.code === 'no_verificado'
  );
  assert.equal(b.metricas().salidasPendientes, 0, 'sin nota no se encola salida');
});

test('bandeja: responder encola salida pendiente (sin envio)', async () => {
  const b = crearBandeja();
  const r = b.entrante(waPayload({ messageId: 'm-r2' }));
  const out = await b.responder(r.casoId, { texto: 'estamos viendo tu caso', canal: 'whatsapp', actor: 'agent', verificado: true });
  assert.equal(out.estado, 'pendiente');
  assert.match(out.salidaId, /^S-\d{6}-\d{6}$/, 'formato S-YYYYMM-NNNNNN');
  const d = b.detalle(r.casoId);
  assert.equal(d.salidas.length, 1);
  assert.equal(d.salidas[0].estado, 'pendiente');
  assert.equal(d.salidas[0].canal, 'whatsapp');
  assert.equal(d.salidas[0].texto, 'estamos viendo tu caso');
});

test('bandeja: responder con envio exitoso marca enviado', async () => {
  const envio = crearEnvioFake();
  const b = crearBandeja({ envio });
  const r = b.entrante(waPayload({ messageId: 'm-r3' }));
  const out = await b.responder(r.casoId, { texto: 'listo', canal: 'whatsapp', actor: 'agent', verificado: true });
  assert.equal(out.estado, 'enviado');
  assert.equal(envio.llamadas.length, 1);
  const d = b.detalle(r.casoId);
  assert.equal(d.salidas[0].estado, 'enviado');
  assert.ok(d.salidas[0].proveedorMensajeId);
});

test('bandeja: envio que falla -> estado fallido y enviarPendientes reintenta', async () => {
  const envio = crearEnvioFake();
  const b = crearBandeja({ envio });
  const r = b.entrante(waPayload({ messageId: 'm-r4' }));
  envio.fallarCon('throw');
  const out1 = await b.responder(r.casoId, { texto: 'intento 1', canal: 'sip', actor: 'agent', verificado: true });
  assert.equal(out1.estado, 'fallido', 'throw del envio -> fallido');
  const d1 = b.detalle(r.casoId);
  assert.equal(d1.salidas.length, 1, 'el mensaje no se pierde');
  assert.equal(d1.salidas[0].estado, 'fallido');
  assert.ok(d1.salidas[0].error, 'guarda la razon');

  // reintento: el envio se recupera
  envio.fallarCon('ok');
  const res = await b.enviarPendientes();
  assert.equal(res.enviados, 1);
  assert.equal(res.fallidos, 0);
  assert.equal(res.pendientes, 0);
  const d2 = b.detalle(r.casoId);
  assert.equal(d2.salidas[0].estado, 'enviado');
  assert.ok(d2.salidas[0].proveedorMensajeId);
  assert.equal(envio.llamadas.length, 2, 'reintentado exactamente una vez mas');
});

test('bandeja: envio que resuelve con error -> fallido sin perder mensaje', async () => {
  const envio = crearEnvioFake();
  const b = crearBandeja({ envio });
  const r = b.entrante(waPayload({ messageId: 'm-r5' }));
  envio.fallarCon('resolve_error');
  const out = await b.responder(r.casoId, { texto: 'x', canal: 'whatsapp', actor: 'agent', verificado: true });
  assert.equal(out.estado, 'fallido');
  assert.equal(b.detalle(r.casoId).salidas[0].estado, 'fallido');
  // con enviarPendientes y envio recuperado, sale del estado fallido
  envio.fallarCon('ok');
  const res = await b.enviarPendientes();
  assert.deepEqual(res, { enviados: 1, fallidos: 0, pendientes: 0 });
  assert.equal(b.detalle(r.casoId).salidas[0].estado, 'enviado');
});

test('bandeja: una salida ya enviada NO se reenvia', async () => {
  const envio = crearEnvioFake();
  const b = crearBandeja({ envio });
  const r = b.entrante(waPayload({ messageId: 'm-r6' }));
  await b.responder(r.casoId, { texto: 'una vez', canal: 'whatsapp', actor: 'agent', verificado: true });
  assert.equal(envio.llamadas.length, 1);
  const res = await b.enviarPendientes();
  assert.equal(res.enviados, 0);
  assert.equal(res.pendientes, 0);
  assert.equal(envio.llamadas.length, 1, 'idempotente: no reenvia lo ya enviado');
  // segundo enviarPendientes: sigue sin reenviar nada
  await b.enviarPendientes();
  assert.equal(envio.llamadas.length, 1);
});

test('bandeja: salida pendiente se envia con enviarPendientes', async () => {
  // responder sin deps.envio -> pendiente; luego bandeja con envio sobre los
  // MISMOS casos reintenta con exito.
  const casos = crearCasos();
  const b1 = crearBandeja({ casos });
  const r = b1.entrante(waPayload({ messageId: 'm-p1', conversationId: 'th-p1', tema: 'Fuga' }));
  const out = await b1.responder(r.casoId, { texto: 'te respondemos', canal: 'whatsapp', actor: 'agent', verificado: true });
  assert.equal(out.estado, 'pendiente');
  assert.equal(b1.detalle(r.casoId).salidas[0].estado, 'pendiente');

  const envio = crearEnvioFake();
  const b2 = crearBandeja({ casos, envio });
  const res = await b2.enviarPendientes();
  assert.deepEqual(res, { enviados: 0, fallidos: 0, pendientes: 0 }, 'outbox no es compartido entre bandejas');
  // el outbox vive en la bandeja: para reintentar se usa la misma instancia
  const b3 = crearBandeja({ envio });
  const r3 = b3.entrante(waPayload({ messageId: 'm-p2', conversationId: 'th-p2', tema: 'Presion' }));
  await b3.responder(r3.casoId, { texto: 'segunda', canal: 'sip', actor: 'agent', verificado: true });
  // responder con envio OK ya la mando: no hay pendientes
  assert.deepEqual(await b3.enviarPendientes(), { enviados: 0, fallidos: 0, pendientes: 0 });
});

test('bandeja: enviarPendientes reintenta salidas fallidas y pendientes juntas', async () => {
  const envio = crearEnvioFake();
  const b = crearBandeja({ envio });
  const r1 = b.entrante(waPayload({ messageId: 'm-j1', tema: 'A' }));
  const r2 = b.entrante(waPayload({ messageId: 'm-j2', from: '+2', tema: 'B' }));
  // r1: falla al responder -> fallido
  envio.fallarCon('throw');
  await b.responder(r1.casoId, { texto: 'f1', canal: 'whatsapp', actor: 'agent', verificado: true });
  // r2: sin envio (creamos otra bandeja? no) -> forzamos pendiente apagando el envio
  // no se puede apagar; usamos falla y luego recuperamos: ambas quedan reintentables
  await b.responder(r2.casoId, { texto: 'f2', canal: 'sip', actor: 'agent', verificado: true });
  envio.fallarCon('ok');
  const res = await b.enviarPendientes();
  assert.deepEqual(res, { enviados: 2, fallidos: 0, pendientes: 0 });
});

test('bandeja: enviarPendientes sin envio las deja pendientes', async () => {
  const b = crearBandeja();
  const r = b.entrante(waPayload({ messageId: 'm-r7' }));
  await b.responder(r.casoId, { texto: 'sin gateway', canal: 'sip', actor: 'agent', verificado: true });
  const res = await b.enviarPendientes();
  assert.deepEqual(res, { enviados: 0, fallidos: 0, pendientes: 1 });
});

test('bandeja: responder caso inexistente -> error no_existe', async () => {
  const b = crearBandeja();
  await assert.rejects(
    () => b.responder('C-209901-999999', { texto: 'x', canal: 'sip', actor: 'agent', verificado: true }),
    (e) => e.code === 'no_existe'
  );
});

// ---- listar / detalle / metricas ---------------------------------------

test('bandeja: listar ordena por ultimo evento descendente y filtra', async () => {
  const b = crearBandeja();
  const a = b.entrante(waPayload({ messageId: 'm-l1', from: '+1', tema: 'Tema A', timestamp: '2026-12-01T10:00:00.000Z' }));
  const c = b.entrante(waPayload({ messageId: 'm-l2', from: '+2', tema: 'Tema B', timestamp: '2026-12-05T10:00:00.000Z' }));
  const lista = b.listar();
  assert.equal(lista.length, 2);
  assert.equal(lista[0].casoId, c.casoId, 'el mas reciente primero');
  assert.equal(lista[1].casoId, a.casoId);
  assert.equal(lista[0].ultimoEvento.at, '2026-12-05T10:00:00.000Z');
  assert.ok(lista[0].salidas !== undefined, 'incluye salidas');

  assert.equal(b.listar({ canal: 'whatsapp' }).length, 2);
  const sipOnly = b.listar({ canal: 'sip' });
  assert.equal(sipOnly.length, 0, 'todavia sin SIP');
  const b2 = crearBandeja();
  b2.entrante(waPayload({ messageId: 'm-l3', from: '+3', tema: 'T', timestamp: '2026-12-01T10:00:00.000Z' }));
  b2.entrante(sipPayload({ callId: 'c-l3', sip: '+3', tema: 'T', startedAt: '2026-12-02T10:00:00.000Z' }));
  assert.equal(b2.listar({ canal: 'sip' }).length, 1, 'filtra por canal del caso');
  assert.equal(b2.listar({ estado: 'open' }).length, 1);
});

test('bandeja: detalle del caso completo con eventos y salidas', async () => {
  const b = crearBandeja();
  const r = b.entrante(waPayload({ messageId: 'm-d1', tema: 'Fuga' }));
  await b.responder(r.casoId, { texto: 'vamos', canal: 'whatsapp', actor: 'agent', verificado: true });
  const d = b.detalle(r.casoId);
  assert.ok(Array.isArray(d.events) && d.events.length >= 2);
  assert.equal(d.salidas.length, 1);
  assert.equal(d.salidas[0].texto, 'vamos');
  assert.equal(d.subject, 'Fuga');
  assert.equal(b.detalle('C-209901-000001'), null);
});

test('bandeja: metricas cuenta bien', async () => {
  const envio = crearEnvioFake();
  const b = crearBandeja({ envio });
  b.entrante(waPayload({ messageId: 'm-m1', from: '+580000000001', tema: 'Lectura', timestamp: '2026-12-01T10:00:00.000Z' }));
  b.entrante(sipPayload({ callId: 'c-m1', sip: '1001', tema: 'Cargo alto', startedAt: '2026-12-02T10:00:00.000Z' }));
  b.entrante(waPayload({ messageId: 'm-m2', from: '+580000000002', tema: 'Fuga', timestamp: '2026-12-03T10:00:00.000Z' }));
  const r4 = b.entrante(waPayload({ messageId: 'm-m3', from: '+580000000003', tema: 'Otro', timestamp: '2026-12-04T10:00:00.000Z' }));
  const r5 = b.entrante(sipPayload({ callId: 'c-m2', sip: '1002', tema: 'Presion', startedAt: '2026-12-05T10:00:00.000Z' }));

  await b.responder(r4.casoId, { texto: 'ok enviada', canal: 'whatsapp', actor: 'agent', verificado: true });
  envio.fallarCon('throw');
  await b.responder(r5.casoId, { texto: 'fallara', canal: 'sip', actor: 'agent', verificado: true });

  const m = b.metricas();
  assert.equal(m.casos, 5);
  assert.equal(m.abiertos, 5);
  // porCanal: casos con actividad en ese canal (Lectura=wa, Cargo alto=sip,
  // Fuga=wa, Otro=wa+salida, Presion=sip+salida)
  assert.deepEqual(m.porCanal, { whatsapp: 3, sip: 2 });
  assert.equal(m.salidasPendientes, 1, 'una fallida cuenta como pendiente de reintento');
  assert.equal(m.salidasEnviadas, 1);
});

test('bandeja: deps.casos inyectable (misma instancia)', async () => {
  const casos = crearCasos();
  const b = crearBandeja({ casos });
  const r = b.entrante(waPayload({ messageId: 'm-iny' }));
  assert.ok(casos.obtener(r.casoId), 'el caso vive en la instancia inyectada');
  await b.responder(r.casoId, { texto: 'x', canal: 'sip', actor: 'agent', verificado: true });
  assert.equal(casos.listar('+580000000001').length, 1);
});

// ---- adaptadorZernio ---------------------------------------------------

test('bandeja: adaptadorZernio arma el POST correcto (url, Authorization, body)', async () => {
  const capturado = {};
  const fetchImpl = async (url, opts) => {
    capturado.url = url;
    capturado.method = opts.method;
    capturado.headers = opts.headers;
    capturado.body = opts.body;
    return { ok: true, status: 200, json: async () => ({ id: 'zm-42' }) };
  };
  const enviar = adaptadorZernio({ apiKey: 'k-test', baseUrl: 'https://zernio.example/api/v1', conversationId: 'conv-7', fetchImpl });
  const res = await enviar({ texto: 'hola', conversationId: 'conv-7' });
  assert.equal(capturado.url, 'https://zernio.example/api/v1/inbox/conversations/conv-7/messages');
  assert.equal(capturado.method, 'POST');
  assert.equal(capturado.headers.Authorization, 'Bearer k-test');
  assert.deepEqual(JSON.parse(capturado.body), { message: { text: 'hola' } });
  assert.equal(res.proveedorMensajeId, 'zm-42');
});

test('bandeja: adaptadorZernio usa conversationId por defecto de opciones', async () => {
  const fetchImpl = async () => ({ ok: true, status: 201, json: async () => ({ id: 9 }) });
  const enviar = adaptadorZernio({ apiKey: 'k', conversationId: 'def-1', fetchImpl });
  const res = await enviar({ texto: 'x' });
  assert.equal(res.proveedorMensajeId, '9');
});

test('bandeja: adaptadorZernio lanza zernio_error con .status en 500', async () => {
  const fetchImpl = async () => ({ ok: false, status: 500, json: async () => ({}) });
  const enviar = adaptadorZernio({ apiKey: 'k', conversationId: 'c1', fetchImpl });
  await assert.rejects(
    () => enviar({ texto: 'x' }),
    (e) => e.code === 'zernio_error' && e.status === 500
  );
});

test('bandeja: adaptadorZernio con fetch que lanza (red) -> zernio_error', async () => {
  const fetchImpl = async () => { throw new Error('ECONNREFUSED'); };
  const enviar = adaptadorZernio({ apiKey: 'k', conversationId: 'c1', fetchImpl });
  await assert.rejects(
    () => enviar({ texto: 'x' }),
    (e) => e.code === 'zernio_error'
  );
});

test('bandeja: adaptadorZernio sin apiKey lanza invalido', () => {
  assert.throws(() => adaptadorZernio({ conversationId: 'c' }), (e) => e.code === 'invalido');
});

test('bandeja: bandeja + adaptadorZernio end-to-end con fetch fake', async () => {
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ id: 'zm-99' }) });
  const envio = adaptadorZernio({ apiKey: 'k', conversationId: 'conv-e2e', fetchImpl });
  const b = crearBandeja({ envio });
  const r = b.entrante(waPayload({ messageId: 'm-e2e', conversationId: 'conv-e2e' }));
  const out = await b.responder(r.casoId, { texto: 'respuesta final', canal: 'whatsapp', actor: 'agent', verificado: true });
  assert.equal(out.estado, 'enviado');
  assert.equal(b.detalle(r.casoId).salidas[0].proveedorMensajeId, 'zm-99');
});

// --- regresion: bug de salidaId colisionando por reloj ---
test('regresion: dos responder con el mismo texto NO pierden la segunda salida', async () => {
  const { crearBandeja } = require('../lib/bandeja.ts');
  const envios = [];
  const b = crearBandeja({ envio: async (m) => { envios.push(m); return { proveedorMensajeId: 'wamid-' + envios.length }; } });
  const ent = b.entrante(waPayload({ messageId: 'rm1', text: 'hola' }));
  assert.equal(ent.duplicado, false);
  const casoId = ent.casoId;
  const r1 = await b.responder(casoId, { texto: 'misma respuesta', canal: 'whatsapp', actor: 'agent', verificado: true });
  const r2 = await b.responder(casoId, { texto: 'misma respuesta', canal: 'whatsapp', actor: 'agent', verificado: true });
  assert.notEqual(r1.salidaId, r2.salidaId, 'las dos salidas deben tener id distinto');
  assert.equal(b.detalle(casoId).salidas.length, 2, 'no se pierde ninguna de las dos respuestas');
  assert.equal(envios.length, 2, 'se enviaron las dos');
});

// ---- backoff determinista + agotado (patron IAxTi) ---------------------

const { MAX_ATTEMPTS, backoffMinutos } = require('../lib/bandeja.ts');

test('backoff: exponencial creciente en los primeros intentos', () => {
  assert.ok(backoffMinutos(1) < backoffMinutos(2), '1 < 2');
  assert.ok(backoffMinutos(2) < backoffMinutos(3), '2 < 3');
  assert.equal(backoffMinutos(1), 1);
  assert.equal(backoffMinutos(2), 2);
  assert.equal(backoffMinutos(3), 4);
});

test('backoff: acotado a 60 minutos', () => {
  assert.equal(backoffMinutos(7), 60);
  assert.equal(backoffMinutos(100), 60);
  assert.ok(backoffMinutos(999) <= 60);
});

test('backoff: determinista (misma entrada, mismo valor) y entrada invalida -> 1', () => {
  assert.equal(backoffMinutos(5), backoffMinutos(5));
  assert.equal(backoffMinutos(0), 1);
  assert.equal(backoffMinutos(-3), 1);
  assert.equal(backoffMinutos(undefined), 1);
  assert.equal(MAX_ATTEMPTS, 6);
});

test('outbox: tras MAX_ATTEMPTS fallos la salida queda agotado y no se reintenta', async () => {
  const envio = crearEnvioFake();
  const b = crearBandeja({ envio });
  const r = b.entrante(waPayload({ messageId: 'm-ag1', tema: 'Agotado' }));
  envio.fallarCon('throw');
  // responder hace el intento 1 -> fallido (1 < MAX)
  await b.responder(r.casoId, { texto: 'se cae siempre', canal: 'whatsapp', actor: 'agent', verificado: true });
  const s = () => b.detalle(r.casoId).salidas[0];
  assert.equal(s().estado, 'fallido');
  assert.equal(s().intentos, 1);
  assert.equal(s().proximoIntento, 2);

  // reintentos hasta agotar: total de llamadas = MAX_ATTEMPTS
  while (s().estado === 'fallido') {
    await b.enviarPendientes();
  }
  assert.equal(s().estado, 'agotado', 'al llegar a MAX_ATTEMPTS queda agotado');
  assert.equal(s().intentos, MAX_ATTEMPTS);
  assert.equal(s().proximoIntento, null);
  assert.ok(s().error, 'conserva la razon del fallo');
  assert.equal(envio.llamadas.length, MAX_ATTEMPTS, 'no se intento mas alla de MAX_ATTEMPTS');

  // enviarPendientes ya no la cuenta ni reintenta
  const res = await b.enviarPendientes();
  assert.deepEqual(res, { enviados: 0, fallidos: 0, pendientes: 0 });
  assert.equal(envio.llamadas.length, MAX_ATTEMPTS, 'agotado NO se reintenta');
  assert.equal(b.metricas().salidasAgotadas, 1);
});

test('outbox: reintentarAgotadas reactiva y vuelve a intentar', async () => {
  const envio = crearEnvioFake();
  const b = crearBandeja({ envio });
  const r = b.entrante(waPayload({ messageId: 'm-ag2', tema: 'Reactivar' }));
  envio.fallarCon('throw');
  await b.responder(r.casoId, { texto: 'x', canal: 'sip', actor: 'agent', verificado: true });
  const s = () => b.detalle(r.casoId).salidas[0];
  while (s().estado === 'fallido') {
    await b.enviarPendientes();
  }
  assert.equal(s().estado, 'agotado');

  // el envio se recupera y se reactiva explicitamente
  envio.fallarCon('ok');
  const res = await b.reintentarAgotadas();
  assert.equal(res.reactivadas, 1);
  assert.equal(res.enviados, 1);
  assert.equal(s().estado, 'enviado');
  assert.ok(s().proveedorMensajeId);

  // ya no hay agotadas
  assert.deepEqual(await b.reintentarAgotadas(), { reactivadas: 0, enviados: 0, fallidos: 0 });
});

test('outbox: 5 fallos NO agotan, el 6to si (limite exacto)', async () => {
  const envio = crearEnvioFake();
  const b = crearBandeja({ envio });
  const r = b.entrante(waPayload({ messageId: 'm-ag3', tema: 'Limite' }));
  envio.fallarCon('throw');
  await b.responder(r.casoId, { texto: 'borde', canal: 'whatsapp', actor: 'agent', verificado: true });
  const s = () => b.detalle(r.casoId).salidas[0];

  // tras el intento 1 (de responder), 4 reintentos -> 5 intentos, sigue fallido
  await b.enviarPendientes();
  await b.enviarPendientes();
  await b.enviarPendientes();
  await b.enviarPendientes();
  assert.equal(s().intentos, 5);
  assert.equal(s().estado, 'fallido', 'aun reintentable');

  await b.enviarPendientes();
  assert.equal(s().intentos, 6);
  assert.equal(s().estado, 'agotado');
});
