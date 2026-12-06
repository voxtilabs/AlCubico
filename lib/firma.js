'use strict';

/**
 * WaterX — verificación de webhooks entrantes de Zernio.
 *
 * Patrón reciclado de IAxTi (JS CommonJS, sin dependencias salvo node:crypto):
 * - Cabecera `X-Zernio-Signature`: HMAC-SHA256 en **hex** (64 chars) del **cuerpo
 *   CRUDO byte a byte**, sin prefijo ni timestamp.
 * - NO se acepta `X-Late-Signature` (nombre viejo): si no está la cabecera
 *   correcta se rechaza.
 * - La protección contra repetición es la deduplicación por `X-Zernio-Event-Id`
 *   (no por timestamp); por eso la firma no incluye timestamp.
 * - Sin secreto o sin firma -> false.
 * - Comparación de tiempo constante (`crypto.timingSafeEqual`); se compara el
 *   largo primero porque timingSafeEqual lanza si los largos difieren.
 */

const crypto = require('crypto');

const CABECERA_FIRMA = 'x-zernio-signature';
const CABECERA_EVENTO = 'x-zernio-event-id';
const RE_HEX64 = /^[0-9a-f]{64}$/;

/** Normaliza headers a un mapa de claves en minúsculas. Acepta objeto plano,
 *  Map y objetos tipo WHATWG `Headers` (forEach/get). */
function normalizarHeaders(headers) {
  const normalizado = Object.create(null);
  if (headers === null || typeof headers !== 'object') return normalizado;

  if (headers instanceof Map) {
    for (const [clave, valor] of headers) {
      normalizado[String(clave).toLowerCase()] = valor;
    }
    return normalizado;
  }

  if (typeof headers.forEach === 'function' && typeof headers.get === 'function') {
    // WHATWG Headers.
    headers.forEach((valor, clave) => {
      normalizado[String(clave).toLowerCase()] = valor;
    });
    return normalizado;
  }

  for (const clave of Object.keys(headers)) {
    normalizado[String(clave).toLowerCase()] = headers[clave];
  }
  return normalizado;
}

function secretoValido(secret) {
  if (typeof secret === 'string') return secret.length > 0;
  return Buffer.isBuffer(secret) && secret.length > 0;
}

/** Firma esperada en hex para el cuerpo crudo dado. */
function firmaEsperada(rawBody, secret) {
  return crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
}

/**
 * verificarFirmaZernio(headers, rawBody, secret) -> boolean
 *
 * @param {object|Map|Headers} headers cabeceras (cualquier capitalización).
 * @param {string|Buffer} rawBody cuerpo CRUDO, byte a byte.
 * @param {string|Buffer} secret secreto compartido del webhook.
 * @returns {boolean} true solo si la firma HMAC-SHA256 hex-64 coincide.
 */
function verificarFirmaZernio(headers, rawBody, secret) {
  if (!secretoValido(secret)) return false;
  if (typeof rawBody !== 'string' && !Buffer.isBuffer(rawBody)) return false;

  const normalizado = normalizarHeaders(headers);
  const firma = normalizado[CABECERA_FIRMA];

  // Sin cabecera correcta (p.ej. solo X-Late-Signature) o formato inválido.
  if (typeof firma !== 'string' || !RE_HEX64.test(firma)) return false;

  let esperada;
  try {
    esperada = firmaEsperada(rawBody, secret);
  } catch (e) {
    return false;
  }

  const recibidaBuf = Buffer.from(firma, 'utf8');
  const esperadaBuf = Buffer.from(esperada, 'utf8');

  // timingSafeEqual lanza si los largos difieren: comparar largo primero.
  if (recibidaBuf.length !== esperadaBuf.length) return false;
  return crypto.timingSafeEqual(recibidaBuf, esperadaBuf);
}

/**
 * extraerEventoId(headers) -> string | null
 *
 * Devuelve el valor de `X-Zernio-Event-Id` (normalizando capitalización), o
 * null si no está. Se usa para deduplicar entregas repetidas del mismo evento.
 */
function extraerEventoId(headers) {
  const normalizado = normalizarHeaders(headers);
  const valor = normalizado[CABECERA_EVENTO];
  if (valor === undefined || valor === null) return null;
  if (typeof valor === 'string') return valor.length > 0 ? valor : null;
  return String(valor);
}

module.exports = { verificarFirmaZernio, extraerEventoId };
