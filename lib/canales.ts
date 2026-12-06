'use strict';


/**
 * WaterX — normalización de entrantes (WhatsApp/Zernio y SIP) a un evento
 * canónico.
 *
 * Decisión de migración a TypeScript (rama ts-b-bandeja):
 * - Se conserva `module.exports` y `require` (CommonJS) para no romper a los
 *   otros módulos de `lib/` (caso, ingesta, validate, cargo, ...) que aún son
 *   `.js` y a los agentes que los migran en paralelo. Node 24 ejecuta `.ts`
 *   nativamente (type-stripping), por lo que los tipos no generan runtime.
 * - La firma exportada NO cambia: mismos nombres y mismas formas de retorno.
 * - Tipos locales con tipos de unión de strings; NADA de `enum`.
 */

/** Canales soportados por la bandeja. */
export type Canal = 'whatsapp' | 'sip';

/** Evento canónico normalizado a partir de un payload crudo de canal. */
export type EventoCanal = {
  canal: Canal;
  eventId: string;
  hilo: string;
  from: string;
  texto: string;
  at: string | number;
};

/** Deduplicador en memoria por `eventId`. */
export type Dedupe = {
  /** `true` si el evento ya se vio antes; registra el primero como no visto. */
  visto(eventId: unknown): boolean;
};

function esTextoValido(valor: unknown): valor is string {
  return typeof valor === 'string' && valor.trim().length > 0;
}

function esTimestampValido(valor: unknown): valor is string | number {
  if (typeof valor === 'number') return Number.isFinite(valor);
  return esTextoValido(valor);
}

function esObjeto(valor: unknown): valor is Record<string, unknown> {
  return valor !== null && typeof valor === 'object' && !Array.isArray(valor);
}

function normalizarWhatsApp(payload: unknown): EventoCanal | null {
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

function normalizarSIP(payload: unknown): EventoCanal | null {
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

function crearDedupe(): Dedupe {
  const vistos = new Set<unknown>();
  return {
    visto(eventId: unknown): boolean {
      if (eventId === undefined || eventId === null) return false;
      if (vistos.has(eventId)) return true;
      vistos.add(eventId);
      return false;
    }
  };
}

module.exports = { normalizarWhatsApp, normalizarSIP, crearDedupe };
