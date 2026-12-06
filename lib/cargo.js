const crypto = require('crypto');

const cache = new Map();

function periodoDe(reading) {
  if (!reading || typeof reading.takenAt !== 'string') return null;
  const t = Date.parse(reading.takenAt);
  if (Number.isNaN(t)) return null;
  return reading.takenAt.slice(0, 7);
}

function stableHash(input) {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

function calcularCargo(anterior, actual, tarifaPorM3) {
  if (!anterior || !actual) {
    return { ok: false, razon: 'revision' };
  }

  if (anterior.evidence == null || anterior.evidence.legible !== true ||
      actual.evidence == null || actual.evidence.legible !== true) {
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
  const monto = Math.round(consumoM3 * tarifaPorM3 * 100) / 100;
  const cargoId = 'cargo_' + stableHash(anterior.accountId + '|' + periodo + '|' + String(actual.value)).slice(0, 32);

  if (cache.has(cargoId)) {
    return cache.get(cargoId);
  }

  const result = { ok: true, cargoId, consumoM3, monto, periodo };
  cache.set(cargoId, result);
  return result;
}

module.exports = { calcularCargo, periodoDe };