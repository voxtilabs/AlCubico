'use strict';

export type {};


/**
 * WaterX — lectura de dígitos del medidor con doble método.
 *
 * Reglas:
 * - Solo los dígitos negros (o sin color) forman el valor en m3.
 * - Un dígito negro con valor nulo/inválido o confiable !== true -> revision.
 * - Posiciones 1..N contiguas y únicas; si falta o se repite -> revision
 *   con motivo 'posiciones_invalidas'.
 * - Para validar se exigen DOS fuentes coincidentes: los dígitos y una
 *   segunda lectura (alternativa). Sin segunda fuente -> revision con
 *   'falta_segundo_metodo'; sin acuerdo -> 'sin_acuerdo_ocr'.
 */

type Digito = { valor?: unknown; color?: unknown; pos?: unknown; confiable?: unknown };
type ResultadoDial = { valorM3: number | null; estado: 'revision' | 'validada'; motivos: string[]; confianza?: number };

function esDigitoValido(valor: unknown): valor is number | string {
  if (typeof valor === 'number') {
    return Number.isInteger(valor) && valor >= 0 && valor <= 9;
  }
  if (typeof valor === 'string') {
    return /^[0-9]$/.test(valor);
  }
  return false;
}

function esNegro(d: unknown): d is Digito {
  // Solo el 'rojo' es dígito decimal (excluido del m3). Todo lo demás —
  // 'negro', sin color o color desconocido — cuenta como dígito de m3:
  // así ningún dígito desaparece en silencio por su color.
  return d !== null && typeof d === 'object' && (d as Digito).color !== 'rojo';
}

function normalizarAlternativa(alternativa: unknown): unknown {
  if (alternativa === null || alternativa === undefined) return undefined;
  if (Array.isArray(alternativa)) {
    // Array de dígitos (segundo método OCR): une y valida.
    if (alternativa.length === 0) return undefined;
    const partes = [];
    for (const d of alternativa) {
      if (d !== null && typeof d === 'object') {
        const digito = d as Digito;
        if (!esDigitoValido(digito.valor)) return null; // inválido -> sin acuerdo
        partes.push(String(digito.valor));
      } else if (esDigitoValido(d)) {
        partes.push(String(d));
      } else {
        return null;
      }
    }
    return parseInt(partes.join(''), 10);
  }
  if (typeof alternativa === 'object') {
    const objeto = alternativa as Record<string, unknown>;
    if (Object.prototype.hasOwnProperty.call(objeto, 'valorM3')) alternativa = objeto.valorM3;
    else if (Object.prototype.hasOwnProperty.call(objeto, 'valor')) alternativa = objeto.valor;
    else return undefined;
  }
  if (typeof alternativa === 'number' && isFinite(alternativa)) return Math.trunc(alternativa);
  if (typeof alternativa === 'string' && /^[0-9]+$/.test(alternativa.trim())) return parseInt(alternativa.trim(), 10);
  return alternativa;
}

function leerDial(digitos: unknown, opciones?: { alternativa?: unknown }): ResultadoDial {
  var lista: Digito[] = Array.isArray(digitos) ? digitos.filter(esNegro) : [];
  var alternativa = opciones ? normalizarAlternativa(opciones.alternativa) : undefined;

  var negros = lista;

  if (negros.length === 0) {
    return { valorM3: null, estado: 'revision', motivos: ['sin_digitos_negros'] };
  }

  // Posiciones: exigimos 1..N contiguas y únicas entre los dígitos de m3.
  var posiciones = [];
  for (const d of negros) {
    var pos = (typeof d.pos === 'number' && isFinite(d.pos)) ? d.pos : null;
    if (pos === null || !Number.isInteger(pos) || pos < 1) {
      return { valorM3: null, estado: 'revision', motivos: ['posiciones_invalidas'] };
    }
    posiciones.push(pos);
  }
  var vistos = new Set();
  for (const p of posiciones) {
    if (vistos.has(p)) {
      return { valorM3: null, estado: 'revision', motivos: ['posiciones_invalidas'] };
    }
    vistos.add(p);
  }
  var max = Math.max.apply(null, posiciones);
  if (vistos.size !== max) {
    // Falta alguna posición intermedia (1..max no contiguos).
    return { valorM3: null, estado: 'revision', motivos: ['posiciones_invalidas'] };
  }

  // Validez de cada dígito negro: valor presente, válido y confiable.
  var motivos: string[] = [];
  negros.forEach(function (d) {
    var pos = (typeof d.pos === 'number' && isFinite(d.pos)) ? d.pos : null;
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

  negros.sort(function (a, b) {
    var posA = (typeof a.pos === 'number' && isFinite(a.pos)) ? a.pos : 0;
    var posB = (typeof b.pos === 'number' && isFinite(b.pos)) ? b.pos : 0;
    return posA - posB;
  });

  var valorM3 = parseInt(negros.map(function (d) { return String(d.valor); }).join(''), 10);

  // Regla de dos métodos: sin segunda fuente no se valida.
  if (alternativa === undefined) {
    return { valorM3: null, estado: 'revision', motivos: ['falta_segundo_metodo'] };
  }
  if (alternativa === null || valorM3 !== alternativa) {
    return { valorM3: null, estado: 'revision', motivos: ['sin_acuerdo_ocr'] };
  }

  var confianza = negros.reduce(function (acc, d) {
    return acc + (d.confiable === true ? 1 : 0);
  }, 0) / negros.length;

  return { valorM3: valorM3, estado: 'validada', confianza: confianza, motivos: [] };
}

module.exports = { leerDial: leerDial };
