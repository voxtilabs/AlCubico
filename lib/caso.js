'use strict';

/**
 * WaterX — casos de atención/reclamo, un caso por (accountId, subject).
 * Módulo puro, sin dependencias.
 *
 * Contrato (contracts/openapi.yaml):
 * - caseId: 'C-' + YYYYMM (UTC de la apertura) + '-' + 6 dígitos del hash.
 * - La unicidad es por (accountId, subjectNormalizado) sin importar status.
 */

const crypto = require('crypto');

const SEPARADOR = '\u0000';

function normalizar(subject) {
  return String(subject).trim().replace(/\s+/g, ' ').toLowerCase();
}

function sha256(texto) {
  return crypto.createHash('sha256').update(texto, 'utf8').digest('hex');
}

function claveCaso(accountId, subjectNormalizado) {
  return String(accountId) + SEPARADOR + subjectNormalizado;
}

function caseIdDe(accountId, subjectNormalizado, fechaAperturaIso) {
  const yyyymm = fechaAperturaIso.slice(0, 7).replace('-', ''); // UTC
  const digits = parseInt(sha256(claveCaso(accountId, subjectNormalizado)).slice(0, 12), 16) % 1e6;
  return 'C-' + yyyymm + '-' + String(digits).padStart(6, '0');
}

function crearCasos() {
  const casos = new Map();
  // Índice por (accountId + subjectNormalizado) para unicidad real.
  const porClave = new Map();

  function evento(channel, actor, kind, note) {
    return {
      at: new Date().toISOString(),
      channel: channel,
      actor: actor,
      kind: kind,
      note: note
    };
  }

  function abrir({ accountId, subject, canal, actor }) {
    if (accountId === undefined || accountId === null || accountId === '' ||
        subject === undefined || subject === null || String(subject).trim() === '') {
      const err = new Error('accountId y subject son obligatorios');
      err.code = 'invalido';
      throw err;
    }

    const subjectNorm = normalizar(subject);
    const key = claveCaso(accountId, subjectNorm);
    const existente = porClave.get(key);

    // Un caso por (accountId, subjectNormalizado) SIN importar el status:
    // reabrir un tema cerrado agrega evento al MISMO caso.
    if (existente) {
      existente.events.push(evento(canal, actor, 'case_opened_again', undefined));
      return existente;
    }

    const apertura = new Date().toISOString();
    const caso = {
      caseId: caseIdDe(accountId, subjectNorm, apertura),
      accountId: accountId,
      subject: subject,
      status: 'open',
      billingBlocked: false,
      events: [evento(canal, actor, 'case_opened', undefined)]
    };
    casos.set(caso.caseId, caso);
    porClave.set(key, caso);
    return caso;
  }

  function agregarNota(caseId, { canal, actor, nota, verificado }) {
    const caso = casos.get(caseId);
    if (!caso) {
      const err = new Error('Caso no existe: ' + caseId);
      err.code = 'no_existe';
      throw err;
    }
    if (verificado !== true) {
      const err = new Error('Nota no verificada');
      err.code = 'no_verificado';
      throw err;
    }
    const duplicado = caso.events.some(
      (e) => e.kind === 'note_added' && e.channel === canal && e.note === nota
    );
    if (duplicado) {
      return { agregado: false };
    }
    caso.events.push(evento(canal, actor, 'note_added', nota));
    return { agregado: true };
  }

  function obtener(caseId) {
    return casos.get(caseId) || null;
  }

  function bloquearCargo(caseId, opts) {
    const caso = casos.get(caseId);
    if (!caso) {
      const err = new Error('Caso no existe: ' + caseId);
      err.code = 'no_existe';
      throw err;
    }
    const o = opts || {};
    caso.billingBlocked = true;
    caso.events.push(evento(o.canal, o.actor, 'cargo_bloqueado', undefined));
    return caso;
  }

  function listar(accountId) {
    return Array.from(casos.values()).filter((c) => c.accountId === accountId);
  }

  return { abrir, agregarNota, obtener, bloquearCargo, listar };
}

module.exports = { crearCasos };
