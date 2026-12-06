'use strict';

function esTextoValido(valor) {
  return typeof valor === 'string' && valor.trim().length > 0;
}

function esTimestampValido(valor) {
  if (typeof valor === 'number') return Number.isFinite(valor);
  return esTextoValido(valor);
}

function esObjeto(valor) {
  return valor !== null && typeof valor === 'object' && !Array.isArray(valor);
}

function normalizarWhatsApp(payload) {
  if (!esObjeto(payload)) return null;
  if (payload.event !== 'message.inbound') return null;
  const data = payload.data;
  if (!esObjeto(data)) return null;

  const messageId = data.messageId;
  const conversationId = data.conversationId;
  const from = data.from;
  const text = data.text;
  const timestamp = data.timestamp;

  if (!esTextoValido(messageId)) return null;
  if (!esTextoValido(conversationId)) return null;
  if (!esTextoValido(from)) return null;
  if (!esTextoValido(text)) return null;
  if (!esTimestampValido(timestamp)) return null;

  return {
    canal: 'whatsapp',
    eventId: messageId,
    hilo: conversationId,
    from: from,
    texto: text,
    at: timestamp
  };
}

function normalizarSIP(payload) {
  if (!esObjeto(payload)) return null;
  if (payload.type !== 'call') return null;
  if (payload.direction !== 'inbound') return null;

  const callId = payload.callId;
  const sip = payload.sip;
  const transcript = payload.transcript;
  const startedAt = payload.startedAt;

  if (!esTextoValido(callId)) return null;
  if (!esTextoValido(sip)) return null;
  if (!esTextoValido(transcript)) return null;
  if (!esTimestampValido(startedAt)) return null;

  return {
    canal: 'sip',
    eventId: callId,
    hilo: sip,
    from: sip,
    texto: transcript,
    at: startedAt
  };
}

function crearDedupe() {
  const vistos = new Set();
  return {
    visto(eventId) {
      if (eventId === undefined || eventId === null) return false;
      if (vistos.has(eventId)) return true;
      vistos.add(eventId);
      return false;
    }
  };
}

module.exports = { normalizarWhatsApp, normalizarSIP, crearDedupe };