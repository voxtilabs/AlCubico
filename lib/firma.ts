'use strict';


/**
 * WaterX — verificación de webhooks entrantes de Zernio.
 *
 * Decisión de migración a TypeScript (rama ts-b-bandeja):
 * - Se conserva `module.exports` y `require` (CommonJS) para no romper a los
 *   otros módulos de `lib/` que aún son `.js`. Node 24 ejecuta `.ts`
 *   nativamente (type-stripping): los tipos se borran y no hay runtime extra.
 * - La firma exportada NO cambia (`verificarFirmaZernio`, `extraerEventoId`).
 * - Solo `export type` (se borra en runtime); las funciones se declaran sin
 *   `export` para no activar el modo ESM de Node.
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

/** Entrada de cabeceras aceptada: objeto plano, `Map` o `Headers` (WHATWG). */
export type HeadersEntrada =
  | Record<string, unknown>
  | Map<unknown, unknown>
  | { forEach(callback: (valor: string, clave: string) => void): void; get(clave: string): unknown };

/** Cuerpo crudo del webhook: string o Buffer, byte a byte. */
export type CuerpoCrudo = string | Buffer;

/** Secreto compartido del webhook: string no vacío o Buffer no vacío. */
export type Secreto = string | Buffer;

const CABECERA_FIRMA = 'x-zernio-signature';
const CABECERA_EVENTO = 'x-zernio-event-id';
const RE_HEX64 = /^[0-9a-f]{64}$/;

/** Normaliza headers a un mapa de claves en minúsculas. Acepta objeto plano,
 *  Map y objetos tipo WHATWG `Headers` (forEach/get). */
function normalizarHeaders(headers: unknown): Record<string, unknown> {
  const normalizado: Record<string, unknown> = Object.create(null);
  if (headers === null || typeof headers !== 'object') return normalizado;

  if (headers instanceof Map) {
    for (const [clave, valor] of headers) {
      normalizado[String(clave).toLowerCase()] = valor;
    }
    return normalizado;
  }

  const h = headers as { forEach?: unknown; get?: unknown };
  if (typeof h.forEach === 'function' && typeof h.get === 'function') {
    // WHATWG Headers.
    (headers as { forEach(cb: (valor: string, clave: string) => void): void }).forEach((valor, clave) => {
      normalizado[String(clave).toLowerCase()] = valor;
    });
    return normalizado;
  }

  for (const clave of Object.keys(headers as Record<string, unknown>)) {
    normalizado[String(clave).toLowerCase()] = (headers as Record<string, unknown>)[clave];
  }
  return normalizado;
}

function secretoValido(secret: unknown): secret is Secreto {
  if (typeof secret === 'string') return secret.length > 0;
  return Buffer.isBuffer(secret) && secret.length > 0;
}

/** Firma esperada en hex para el cuerpo crudo dado. */
function firmaEsperada(rawBody: CuerpoCrudo, secret: Secreto): string {
  return crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
}

/**
 * verificarFirmaZernio(headers, rawBody, secret) -> boolean
 *
 * @param headers cabeceras (cualquier capitalización).
 * @param rawBody cuerpo CRUDO, byte a byte.
 * @param secret secreto compartido del webhook.
 * @returns true solo si la firma HMAC-SHA256 hex-64 coincide.
 */
function verificarFirmaZernio(headers: unknown, rawBody: unknown, secret: unknown): boolean {
  if (!secretoValido(secret)) return false;
  if (typeof rawBody !== 'string' && !Buffer.isBuffer(rawBody)) return false;

  const normalizado = normalizarHeaders(headers);
  const firma = normalizado[CABECERA_FIRMA];

  // Sin cabecera correcta (p.ej. solo X-Late-Signature) o formato inválido.
  if (typeof firma !== 'string' || !RE_HEX64.test(firma)) return false;

  let esperada: string;
  try {
    esperada = firmaEsperada(rawBody, secret);
  } catch (_e) {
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
function extraerEventoId(headers: unknown): string | null {
  const normalizado = normalizarHeaders(headers);
  const valor = normalizado[CABECERA_EVENTO];
  if (valor === undefined || valor === null) return null;
  if (typeof valor === 'string') return valor.length > 0 ? valor : null;
  return String(valor);
}

module.exports = { verificarFirmaZernio, extraerEventoId };
