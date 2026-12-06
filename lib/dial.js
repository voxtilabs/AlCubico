'use strict';

function esDigitoValido(valor) {
  if (typeof valor === 'number') {
    return Number.isInteger(valor) && valor >= 0 && valor <= 9;
  }
  if (typeof valor === 'string') {
    return /^[0-9]$/.test(valor);
  }
  return false;
}

function normalizarAlternativa(alternativa) {
  if (alternativa === null || alternativa === undefined) return undefined;
  if (typeof alternativa === 'object') {
    if (Object.prototype.hasOwnProperty.call(alternativa, 'valorM3')) alternativa = alternativa.valorM3;
    else if (Object.prototype.hasOwnProperty.call(alternativa, 'valor')) alternativa = alternativa.valor;
    else return undefined;
  }
  if (typeof alternativa === 'number' && isFinite(alternativa)) return Math.trunc(alternativa);
  if (typeof alternativa === 'string' && /^[0-9]+$/.test(alternativa.trim())) return parseInt(alternativa.trim(), 10);
  return alternativa;
}

function leerDial(digitos, opciones) {
  var lista = Array.isArray(digitos) ? digitos : [];
  var alternativa = opciones ? normalizarAlternativa(opciones.alternativa) : undefined;

  var negros = lista.filter(function (d) {
    return d !== null && typeof d === 'object' && d.color === 'negro';
  });

  if (negros.length === 0) {
    return { valorM3: null, estado: 'revision', motivos: ['sin_digitos_negros'] };
  }

  negros.sort(function (a, b) {
    var posA = (typeof a.pos === 'number' && isFinite(a.pos)) ? a.pos : 0;
    var posB = (typeof b.pos === 'number' && isFinite(b.pos)) ? b.pos : 0;
    return posA - posB;
  });

  var motivos = [];
  negros.forEach(function (d) {
    var pos = (typeof d.pos === 'number' && isFinite(d.pos)) ? d.pos : null;
    if (pos === null) {
      motivos.push('pos_invalido');
    }
    if (d.valor === null || d.valor === undefined) {
      motivos.push(pos === null ? 'valor_nulo' : 'valor_nulo_pos_' + pos);
    } else if (!esDigitoValido(d.valor)) {
      motivos.push(pos === null ? 'valor_invalido' : 'valor_invalido_pos_' + pos);
    }
    if (d.confiable !== true) {
      motivos.push(pos === null ? 'no_confiable' : 'no_confiable_pos_' + pos);
    }
  });

  if (motivos.length > 0) {
    return { valorM3: null, estado: 'revision', motivos: motivos };
  }

  var valorM3 = parseInt(negros.map(function (d) { return String(d.valor); }).join(''), 10);

  if (alternativa !== undefined && valorM3 !== alternativa) {
    return { valorM3: null, estado: 'revision', motivos: ['sin_acuerdo_ocr'] };
  }

  var confianza = negros.reduce(function (acc, d) {
    return acc + (d.confiable === true ? 1 : 0);
  }, 0) / negros.length;

  return { valorM3: valorM3, estado: 'validada', confianza: confianza, motivos: [] };
}

module.exports = { leerDial: leerDial };