'use strict';

export type {};

/**
 * WaterX — ingesta de lecturas con idempotencia por (accountId, captureId).
 * Módulo puro, sin dependencias.
 *
 * Contrato (contracts/openapi.yaml):
 * - readingId: 'R-' + YYYYMM (UTC de takenAt) + '-' + 6 dígitos del hash.
 * - La clave interna usa un separador seguro ('\u0000') para evitar
 *   colisiones de concatenación ((AB,C) vs (A,BC)).
 */

const crypto = require('crypto');
type Evidence = { type?: unknown; legible?: unknown; hash?: unknown };
type Lectura = { readingId?: string; accountId: string; captureId: string; takenAt: string; value: number; unit: 'm3'; evidence: Evidence };
type ErrorCode = Error & { code: string };

const SEPARADOR = '\u0000';

function sha256(input: unknown): string {
  return crypto.createHash('sha256').update(String(input), 'utf8').digest('hex');
}

function clave(accountId: unknown, captureId: unknown): string {
  return String(accountId) + SEPARADOR + String(captureId);
}

function crearError(code: string, message: string): ErrorCode {
  const err = new Error(message) as ErrorCode;
  err.code = code;
  return err;
}

function esEnteroNoNegativo(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0;
}

function lecturaEstructuraValida(lectura: any): boolean {
  return Boolean(
    lectura
      && esEnteroNoNegativo(lectura.value)
      && lectura.unit === 'm3'
      && lectura.evidence != null
      && typeof lectura.evidence === 'object'
  );
}

/** Normaliza takenAt a ISO UTC; null si no es una fecha válida. */
function normalizarTakenAt(takenAt: unknown): string | null {
  if (typeof takenAt !== 'string') return null;
  const t = Date.parse(takenAt);
  if (Number.isNaN(t)) return null;
  return new Date(t).toISOString();
}

function readingIdDe(accountId: unknown, captureId: unknown, takenAtIso: string): string {
  const yyyymm = takenAtIso.slice(0, 7).replace('-', ''); // UTC
  const digits = parseInt(sha256(clave(accountId, captureId)).slice(0, 12), 16) % 1e6;
  return 'R-' + yyyymm + '-' + String(digits).padStart(6, '0');
}

function crearIngesta() {
  const registros = new Map<string, Lectura>();

  function registrar(lectura: any) {
    if (!lectura || typeof lectura !== 'object') {
      throw crearError('invalido', 'lectura invalida');
    }

    const accountId = lectura.accountId;
    const captureId = lectura.captureId;

    if (accountId === undefined || accountId === null || accountId === '' ||
        captureId === undefined || captureId === null || captureId === '') {
      throw crearError('invalido', 'accountId y captureId son obligatorios');
    }

    // Validación de estructura antes de tocar el store.
    if (!lecturaEstructuraValida(lectura)) {
      throw crearError('invalido', 'value debe ser entero >=0, unit m3 y evidence obligatoria');
    }

    const takenAtIso = normalizarTakenAt(lectura.takenAt);
    if (takenAtIso === null) {
      throw crearError('invalido', 'takenAt debe ser una fecha valida');
    }

    const key = clave(accountId, captureId);
    const existente = registros.get(key);

    if (existente) {
      const legibleExistente = existente.evidence ? existente.evidence.legible : undefined;
      const hashExistente = existente.evidence ? existente.evidence.hash : undefined;
      const legibleNuevo = lectura.evidence ? lectura.evidence.legible : undefined;
      const hashNuevo = lectura.evidence ? lectura.evidence.hash : undefined;
      const typeExistente = existente.evidence ? existente.evidence.type : undefined;
      const typeNuevo = lectura.evidence ? lectura.evidence.type : undefined;

      // Comparación en forma normalizada (takenAt en UTC ISO) para que
      // '2026-12-01T01:00:00+01:00' y '2026-12-01T00:00:00Z' no generen conflicto.
      if (existente.value === lectura.value &&
          normalizarTakenAt(existente.takenAt) === takenAtIso &&
          legibleExistente === legibleNuevo &&
          hashExistente === hashNuevo &&
          typeExistente === typeNuevo) {
        return { creado: false, registro: existente };
      }

      throw crearError('conflicto', 'la clave ya existe con contenido distinto');
    }

    const readingId = readingIdDe(accountId, captureId, takenAtIso);

    const registro = {
      readingId: readingId,
      accountId: accountId,
      captureId: captureId,
      takenAt: takenAtIso,
      value: lectura.value,
      unit: 'm3' as const,
      evidence: {
        type: lectura.evidence ? lectura.evidence.type : undefined,
        legible: lectura.evidence ? lectura.evidence.legible : undefined,
        hash: lectura.evidence ? lectura.evidence.hash : undefined
      }
    };

    registros.set(key, registro);
    return { creado: true, registro: registro };
  }

  function obtener(accountId: unknown, captureId: unknown): Lectura | null {
    if (accountId === undefined || accountId === null ||
        captureId === undefined || captureId === null) {
      return null;
    }
    return registros.get(clave(accountId, captureId)) || null;
  }

  function listar(accountId?: unknown): Lectura[] {
    const valores = Array.from(registros.values());
    const filtrados = accountId === undefined ? valores : valores.filter(r => r.accountId === accountId);
    return filtrados.sort((a, b) => {
      if (a.takenAt < b.takenAt) return -1;
      if (a.takenAt > b.takenAt) return 1;
      return 0;
    });
  }

  function resumen(accountId?: unknown) {
    const items = listar(accountId);
    const cuentas = Array.from(new Set(items.map(r => r.accountId)));
    const ultimaLectura = items.length ? items[items.length - 1] : null;
    return {
      accountId: accountId === undefined ? null : String(accountId),
      totalLecturas: items.length,
      cuentas: cuentas.length,
      ultimaLectura: ultimaLectura
    };
  }

  function total() {
    return registros.size;
  }

  return { registrar: registrar, obtener: obtener, listar: listar, resumen: resumen, total: total };
}

module.exports = { crearIngesta: crearIngesta };
