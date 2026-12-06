'use strict';

export type {};

/**
 * WaterX — verificación de identidad por código de un solo uso (OTP).
 *
 * Módulo puro, CommonJS, sin dependencias salvo `node:crypto`.
 *
 * Reglas duras:
 * - NUNCA se guarda el código en claro: en el store solo hay sha256(codigo).
 * - La comparación es de tiempo constante (`crypto.timingSafeEqual`) sobre los
 *   hashes (mismo largo -> 32 bytes -> no lanza).
 * - El código es de un solo uso: al verificarlo con éxito se consume.
 * - No se revelan datos de cuenta si el token no está autorizado.
 * - Determinista para test: `ahora` y `random` se inyectan. Nada de Math.random.
 *
 * API:
 *   const inst = crearIdentidad({ ahora, random, ttlMs, maxIntentos, longitud });
 *   inst.solicitar(contacto)      -> { contacto, codigo, expiraEn }  (demo)
 *   inst.verificar(contacto, cod) -> { ok:true, token } | { ok:false, razon }
 *   inst.autorizado(token)        -> { contacto, expiraEn } | null
 *   inst.revocar(token)
 *
 * NOTA: `solicitar` devuelve el código SOLO porque es una demo. En producción
 * no debe devolverse; se entrega por SMS/WhatsApp.
 */

const crypto = require('node:crypto');
type ErrorCode = Error & { code: string };
type Solicitud = { hash: string; intentos: number; expiraEn: number };
type Sesion = { contacto: unknown; expiraEn: number };

const TTL_DEFAULT = 5 * 60 * 1000; // 5 minutos
const MAX_INTENTOS_DEFAULT = 3;
const LONGITUD_DEFAULT = 6;
const SEPARADOR = '\u0000';

/** sha256 hex de un texto. */
function sha256(texto: unknown): string {
  return crypto.createHash('sha256').update(String(texto), 'utf8').digest('hex');
}

/** RNG por defecto (para uso real): criptográfico, jamás Math.random. */
function randomCripto(): number {
  return crypto.randomInt(0, 1000000) / 1000000;
}

/** Genera un OTP de `n` dígitos usando `random` inyectable. */
function generarCodigo(n: number, random: () => number): string {
  let codigo = '';
  for (let i = 0; i < n; i++) {
    // random en [0,1]; se acota por si el doble devuelve exactamente 1.
    const digito = Math.min(9, Math.floor(random() * 10));
    codigo += String(digito);
  }
  return codigo;
}

/**
 * crearIdentidad(deps) -> instancia.
 *
 * @param {object} [deps]
 * @param {Function} [deps.ahora]        devuelve ms (default Date.now).
 * @param {Function} [deps.random]       devuelve [0,1] (default cripto).
 * @param {number}   [deps.ttlMs]        vigencia OTP y token (default 5 min).
 * @param {number}   [deps.maxIntentos]  intentos por solicitud (default 3).
 * @param {number}   [deps.longitud]     dígitos del OTP (default 6).
 */
function crearIdentidad(deps: { ahora?: () => number; random?: () => number; ttlMs?: number; maxIntentos?: number; longitud?: number } = {}) {
  const d = deps || {};
  const ahora = typeof d.ahora === 'function' ? d.ahora : Date.now;
  const random = typeof d.random === 'function' ? d.random : randomCripto;
  const ttlMs = Number.isInteger(d.ttlMs) && (d.ttlMs as number) > 0 ? d.ttlMs as number : TTL_DEFAULT;
  const maxIntentos = Number.isInteger(d.maxIntentos) && (d.maxIntentos as number) > 0
    ? d.maxIntentos as number
    : MAX_INTENTOS_DEFAULT;
  const longitud = Number.isInteger(d.longitud) && (d.longitud as number) > 0
    ? d.longitud as number
    : LONGITUD_DEFAULT;

  // contacto -> { hash, intentos, expiraEn }
  const solicitudes = new Map<string, Solicitud>();
  // token -> { contacto, expiraEn }
  const sesiones = new Map<string, Sesion>();

  function claveSolicitud(contacto: unknown): string {
    return String(contacto);
  }

  /**
   * solicitar(contacto) -> { contacto, codigo, expiraEn }
   * Genera un OTP nuevo, guarda solo su hash y reinicia intentos.
   */
  function solicitar(contacto: unknown) {
    if (contacto === undefined || contacto === null || String(contacto).trim() === '') {
      const err = new Error('contacto es obligatorio') as ErrorCode;
      err.code = 'invalido';
      throw err;
    }

    const codigo = generarCodigo(longitud, random);
    const expiraEn = ahora() + ttlMs;

    solicitudes.set(claveSolicitud(contacto), {
      hash: sha256(codigo),
      intentos: 0,
      expiraEn: expiraEn
    });

    // El código se devuelve SOLO por ser demo.
    return { contacto: contacto, codigo: codigo, expiraEn: expiraEn };
  }

  /** Comparación de tiempo constante entre el código recibido y el hash guardado. */
  function coincide(codigo: unknown, hashGuardado: string): boolean {
    const recibido = crypto.createHash('sha256').update(String(codigo), 'utf8').digest();
    const guardado = Buffer.from(hashGuardado, 'hex');
    if (recibido.length !== guardado.length) return false;
    return crypto.timingSafeEqual(recibido, guardado);
  }

  /**
   * verificar(contacto, codigo) -> { ok:true, token } | { ok:false, razon }
   * razon: 'sin_solicitud' | 'expirado' | 'intentos_agotados' | 'invalido'.
   */
  function verificar(contacto: unknown, codigo: unknown) {
    const clave = claveSolicitud(contacto);
    const solicitud = solicitudes.get(clave);

    if (!solicitud) return { ok: false, razon: 'sin_solicitud' };

    if (ahora() >= solicitud.expiraEn) {
      return { ok: false, razon: 'expirado' };
    }

    if (solicitud.intentos >= maxIntentos) {
      return { ok: false, razon: 'intentos_agotados' };
    }

    if (coincide(codigo, solicitud.hash)) {
      // OTP de un solo uso: se consume al verificarlo.
      solicitudes.delete(clave);

      const expiraEn = ahora() + ttlMs;
      const token = sha256(
        'token' + SEPARADOR + String(contacto) + SEPARADOR +
        solicitud.hash + SEPARADOR + String(expiraEn)
      );
      sesiones.set(token, { contacto: contacto, expiraEn: expiraEn });
      return { ok: true, token: token };
    }

    solicitud.intentos += 1;
    if (solicitud.intentos >= maxIntentos) {
      return { ok: false, razon: 'intentos_agotados' };
    }
    return { ok: false, razon: 'invalido' };
  }

  /**
   * autorizado(token) -> { contacto, expiraEn } | null
   * Devuelve la sesión solo si el token existe y no expiró.
   */
  function autorizado(token: unknown) {
    if (typeof token !== 'string' || token.length === 0) return null;
    const sesion = sesiones.get(token);
    if (!sesion) return null;
    if (ahora() >= sesion.expiraEn) {
      sesiones.delete(token);
      return null;
    }
    return { contacto: sesion.contacto, expiraEn: sesion.expiraEn };
  }

  /** revocar(token): invalida la sesión. Devuelve true si existía. */
  function revocar(token: unknown): boolean {
    if (typeof token !== 'string' || token.length === 0) return false;
    return sesiones.delete(token);
  }

  /** Solo para tests: snapshot del estado interno (nunca expone códigos en claro). */
  function _debug() {
    const solicitudesSnapshot = [];
    for (const [contacto, s] of solicitudes) {
      solicitudesSnapshot.push({
        contacto: contacto,
        hash: s.hash,
        intentos: s.intentos,
        expiraEn: s.expiraEn
      });
    }
    return {
      solicitudes: solicitudesSnapshot,
      tokens: Array.from(sesiones.keys())
    };
  }

  return {
    solicitar: solicitar,
    verificar: verificar,
    autorizado: autorizado,
    revocar: revocar,
    _debug: _debug
  };
}

module.exports = { crearIdentidad };
