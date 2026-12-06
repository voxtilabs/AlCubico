'use strict';

export type {};

/**
 * WaterX — cálculo de cargo por periodo (billing).
 * Módulo puro, sin dependencias, sin estado entre llamadas.
 *
 * Contrato (contracts/openapi.yaml, schema Cargo):
 * - monto: CLP enteros
 * - cargoId: 'CARGO-' + YYYYMM + '-' + 6 dígitos
 * - razones de rechazo: revision, retroceso, cuenta_distinta,
 *   no_consecutivas, tarifa_invalida, lectura_invalida
 */

const crypto = require('crypto');
type Lectura = { accountId?: string; takenAt: string; value: number; unit: string; evidence?: { legible?: boolean } };
type Cargo = { ok: true; cargoId: string; consumoM3: number; monto: number; periodo: string } | { ok: false; razon: string };

function periodoDe(reading: Lectura | null | undefined): string | null {
  if (!reading || typeof reading.takenAt !== 'string') return null;
  const t = Date.parse(reading.takenAt);
  if (Number.isNaN(t)) return null;
  return reading.takenAt.slice(0, 7);
}

function stableHash(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

function lecturaValida(reading: Lectura | null | undefined): boolean {
  return Boolean(
    reading
      && Number.isInteger(reading.value) && reading.value >= 0
      && reading.unit === 'm3'
  );
}

/**
 * Determina si una lectura es suficiente para cobrar: estructura válida
 * (entero >=0, m3) y evidencia legible.
 */
function cobrable(reading: Lectura | null | undefined): boolean {
  if (!reading || !lecturaValida(reading)) return false;
  return Boolean(reading.evidence && reading.evidence.legible === true);
}

function cargoIdDe(accountId: string | undefined, periodo: string, valorAnterior: number, valorActual: number, tarifa: number): string {
  const seed = JSON.stringify([accountId, periodo, valorAnterior, valorActual, tarifa]);
  const digits = parseInt(stableHash(seed).slice(0, 12), 16) % 1e6;
  return 'CARGO-' + periodo.replace('-', '') + '-' + String(digits).padStart(6, '0');
}

function calcularCargo(anterior: Lectura | null | undefined, actual: Lectura | null | undefined, tarifaPorM3: number): Cargo {
  // Validación de tarifa: finita y no negativa.
  if (!Number.isFinite(tarifaPorM3) || tarifaPorM3 < 0) {
    return { ok: false, razon: 'tarifa_invalida' };
  }

  if (!anterior || !actual) {
    return { ok: false, razon: 'revision' };
  }

  // Validación de lecturas: enteros >= 0 y unidad m3.
  if (!lecturaValida(anterior) || !lecturaValida(actual)) {
    return { ok: false, razon: 'lectura_invalida' };
  }

  if (!cobrable(anterior) || !cobrable(actual)) {
    return { ok: false, razon: 'revision' };
  }

  if (anterior.accountId !== actual.accountId) {
    return { ok: false, razon: 'cuenta_distinta' };
  }

  const tAnterior = Date.parse(anterior.takenAt);
  const tActual = Date.parse(actual.takenAt);
  if (Number.isNaN(tAnterior) || Number.isNaN(tActual) || tActual <= tAnterior) {
    return { ok: false, razon: 'no_consecutivas' };
  }

  if (actual.value < anterior.value) {
    return { ok: false, razon: 'retroceso' };
  }

  const periodo = periodoDe(actual);
  if (periodo == null) {
    return { ok: false, razon: 'revision' };
  }

  const consumoM3 = actual.value - anterior.value;
  const monto = Math.round(consumoM3 * tarifaPorM3); // CLP enteros
  const cargoId = cargoIdDe(anterior.accountId, periodo, anterior.value, actual.value, tarifaPorM3);

  // Sin caché: mismo input -> mismo cargoId (determinismo por hash).
  return { ok: true, cargoId, consumoM3, monto, periodo };
}

module.exports = { calcularCargo, periodoDe };
