'use strict';

export type {};


/**
 * WaterX — validación de lecturas de medidor (reglas V1-V5 del contrato).
 * Módulo puro, sin dependencias. Usado por tests y por el mockup vía data-attributes.
 */

type Lectura = { readingId?: unknown; accountId?: unknown; takenAt?: unknown; value?: number; unit?: unknown; evidence?: { legible?: unknown; hash?: unknown } };
type CasoBloqueo = { billingBlocked?: boolean; status?: string; events?: { at?: string }[] };
type Checks = Record<string, boolean>;
type Resultado = { valid: boolean; reason: string | null; billingBlocked: boolean; suspicious: boolean; checks: Checks };

const DEFAULT_MAX_JUMP = 1000; // m3, umbral demo de salto sospechoso

/**
 * Valida una lectura contra la previa de la misma cuenta.
 * @param {object} reading - lectura actual (contrato docs/CONTRATO.md)
 * @param {object|null} previous - lectura previa de la cuenta (o null si es la primera)
 * @param {object} [opts]
 * @param {number} [opts.maxJump] - umbral de salto sospechoso (default 1000)
 * @returns {{valid:boolean, reason:string|null, billingBlocked:boolean, suspicious:boolean, checks:Object}}
 */
function validateReading(reading: Lectura | null | undefined, previous: Lectura | null, opts: { maxJump?: number } = {}): Resultado {
  const maxJump = Number.isFinite(opts.maxJump) ? opts.maxJump as number : DEFAULT_MAX_JUMP;
  const checks: Checks = {};

  // V1: valor entero >= 0
  const v1 = Boolean(reading && Number.isInteger(reading.value) && reading.value! >= 0);
  checks.V1_valueIntegerNonNegative = v1;
  if (!v1) {
    return result(false, 'valor_invalido', false, false, checks);
  }

  // V3: cero permitido solo como primera lectura de la cuenta.
  // Se evalua antes que V2: cero_posterior es mas especifico que retroceso.
  let v3 = true;
  if (reading && reading.value === 0 && previous && Number.isInteger(previous.value) && (previous.value as number) > 0) {
    v3 = false;
  }
  checks.V3_ceroSoloPrimera = v3;
  if (!v3) {
    return result(false, 'cero_posterior', false, false, checks);
  }

  // V2: avance (no retroceso)
  let v2 = true;
  if (previous && Number.isInteger(previous.value)) {
    v2 = reading!.value! >= previous.value!;
  }
  checks.V2_noRetroceso = v2;
  if (!v2) {
    return result(false, 'retroceso', false, false, checks);
  }

  // V4: evidencia ilegible -> lectura válida pero no cobrable
  const evidence = (reading && reading.evidence) || {};
  const v4 = evidence.legible === true;
  checks.V4_evidenciaLegible = v4;

  // V5: salto sospechoso (aviso, no error)
  const jump = reading && previous && Number.isInteger(previous.value) ? reading.value! - previous.value! : null;
  const v5 = !(jump !== null && jump > maxJump);
  checks.V5_saltoRazonable = v5;

  return result(true, null, !v4, !v5, checks);
}

function result(valid: boolean, reason: string | null, billingBlocked: boolean, suspicious: boolean, checks: Checks): Resultado {
  return { valid, reason, billingBlocked, suspicious, checks };
}

/**
 * Determina si el cargo de una cuenta está bloqueado:
 * - lectura más reciente con evidencia ilegible (V4), o
 * - caso abierto con billingBlocked=true sin lectura legible posterior.
 * @param {Array} readings - lecturas de la cuenta ordenadas por takenAt
 * @param {Array} [cases] - casos de la cuenta
 */
function isBillingBlocked(readings: Lectura[], cases: CasoBloqueo[] = []): boolean {
  const ordered = [...(readings || [])].sort((a, b) => String(a.takenAt).localeCompare(String(b.takenAt)));
  if (ordered.length === 0) {
    return cases.some((c) => c && c.billingBlocked && c.status !== 'closed');
  }
  const last = ordered[ordered.length - 1]!;
  const lastIllegible = !(last.evidence && last.evidence.legible === true);

  const blockedCase = cases.find((c) => c && c.billingBlocked && c.status !== 'closed');
  if (!blockedCase) {
    return lastIllegible;
  }
  // ¿hay lectura legible posterior a la apertura del caso? (aprox: posterior al primer evento)
  const openedAt = blockedCase.events && blockedCase.events.length
    ? blockedCase.events[0].at
    : null;
  const legibleAfter = ordered.some((r) => {
    const legible = r.evidence && r.evidence.legible === true;
    const after = openedAt ? String(r.takenAt) > String(openedAt) : false;
    return legible && after;
  });
  return lastIllegible || !legibleAfter;
}

/** Valida la estructura mínima de un fixture de lectura (para tests de contrato). */
function isReadingShapeOk(r: Lectura | null | undefined): boolean {
  return Boolean(
    r && typeof r.readingId === 'string' && /^R-\d{6}-\d{6}$/.test(r.readingId)
      && typeof r.accountId === 'string' && /^WX-\d{6}$/.test(r.accountId)
      && typeof r.takenAt === 'string'
      && Number.isInteger(r.value) && r.value! >= 0
      && r.unit === 'm3'
      && r.evidence && typeof r.evidence.legible === 'boolean'
      && typeof r.evidence.hash === 'string'
  );
}

module.exports = { validateReading, isBillingBlocked, isReadingShapeOk, DEFAULT_MAX_JUMP };
