const crypto = require('crypto');

function normalizar(subject) {
  return String(subject).trim().replace(/\s+/g, ' ').toLowerCase();
}

function sha256(texto) {
  return crypto.createHash('sha256').update(texto).digest('hex');
}

function crearCasos() {
  const casos = new Map();

  function caseIdDe(accountId, subject) {
    return 'C-' + sha256(accountId + subject).slice(0, 12);
  }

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
    const subjectNorm = normalizar(subject);

    for (const caso of casos.values()) {
      if (
        caso.accountId === accountId &&
        caso.status === 'open' &&
        normalizar(caso.subject) === subjectNorm
      ) {
        caso.events.push(evento(canal, actor, 'case_opened_again', undefined));
        return caso;
      }
    }

    const caso = {
      caseId: caseIdDe(accountId, subject),
      accountId: accountId,
      subject: subject,
      status: 'open',
      billingBlocked: false,
      events: [evento(canal, actor, 'case_opened', undefined)]
    };
    casos.set(caso.caseId, caso);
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