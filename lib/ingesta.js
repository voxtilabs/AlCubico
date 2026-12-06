'use strict';

const crypto = require('crypto');

function sha256(input) {
  return crypto.createHash('sha256').update(String(input), 'utf8').digest('hex');
}

function crearError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function crearIngesta() {
  const registros = new Map();

  function clave(accountId, captureId) {
    return accountId + '|' + captureId;
  }

  function registrar(lectura) {
    if (!lectura || typeof lectura !== 'object') {
      throw crearError('invalido', 'lectura invalida');
    }

    const accountId = lectura.accountId;
    const captureId = lectura.captureId;

    if (accountId === undefined || accountId === null || accountId === '' ||
        captureId === undefined || captureId === null || captureId === '') {
      throw crearError('invalido', 'accountId y captureId son obligatorios');
    }

    const key = clave(accountId, captureId);
    const existente = registros.get(key);

    if (existente) {
      const legibleExistente = existente.evidence ? existente.evidence.legible : undefined;
      const hashExistente = existente.evidence ? existente.evidence.hash : undefined;
      const legibleNuevo = lectura.evidence ? lectura.evidence.legible : undefined;
      const hashNuevo = lectura.evidence ? lectura.evidence.hash : undefined;

      if (existente.value === lectura.value &&
          existente.takenAt === lectura.takenAt &&
          legibleExistente === legibleNuevo &&
          hashExistente === hashNuevo) {
        return { creado: false, registro: existente };
      }

      throw crearError('conflicto', 'la clave ya existe con contenido distinto');
    }

    const readingId = 'R-' + sha256(accountId + captureId).slice(0, 12);

    const registro = {
      readingId: readingId,
      accountId: accountId,
      captureId: captureId,
      takenAt: lectura.takenAt,
      value: lectura.value,
      unit: lectura.unit !== undefined ? lectura.unit : 'm3',
      evidence: {
        type: lectura.evidence ? lectura.evidence.type : undefined,
        legible: lectura.evidence ? lectura.evidence.legible : undefined,
        hash: lectura.evidence ? lectura.evidence.hash : undefined
      }
    };

    registros.set(key, registro);
    return { creado: true, registro: registro };
  }

  function obtener(accountId, captureId) {
    if (accountId === undefined || accountId === null ||
        captureId === undefined || captureId === null) {
      return null;
    }
    return registros.get(clave(accountId, captureId)) || null;
  }

  function listar(accountId) {
    return Array.from(registros.values())
      .filter(r => r.accountId === accountId)
      .sort((a, b) => {
        if (a.takenAt < b.takenAt) return -1;
        if (a.takenAt > b.takenAt) return 1;
        return 0;
      });
  }

  function total() {
    return registros.size;
  }

  return { registrar: registrar, obtener: obtener, listar: listar, total: total };
}

module.exports = { crearIngesta: crearIngesta };