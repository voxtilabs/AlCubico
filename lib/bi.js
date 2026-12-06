'use strict';

/**
 * WaterX — panel BI del administrador con MÉTRICAS PREDEFINIDAS.
 *
 * Módulo CommonJS, sin dependencias. Regla dura del producto:
 * el administrador NO genera SQL ni código; el texto de la pregunta solo
 * selecciona una métrica del catálogo por emparejamiento determinista de
 * palabras clave. Nunca se inventa una cifra: si no hay métrica que
 * corresponda, se responde `sin_metrica` con resultado `null`.
 *
 * Reutiliza (inyectadas por dependencia, ver crearBI):
 * - lib/ingesta.js → lectura: { accountId, value, unit, takenAt, evidence.legible }.
 * - lib/caso.js    → caso: { status, events[].channel }.
 * - lib/cargo.js   → calcularCargo(anterior, actual, tarifa) para cargos.
 * - lib/bandeja.js → metricas()/listar() para outbox y casos visibles.
 *
 * Forma de cada entrada del catálogo: { nombre, descripcion, calcular(ctx) }.
 */

const { calcularCargo } = require('./cargo.js');

// ---------------------------------------------------------------------------
// Helpers de entrada (tolerantes: nunca lanzan por datos inyectados raros)
// ---------------------------------------------------------------------------

function esObjeto(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function esLegible(lectura) {
  return Boolean(
    lectura
      && esObjeto(lectura.evidence)
      && lectura.evidence.legible === true
  );
}

function normalizarFiltro(filtro) {
  return esObjeto(filtro) ? filtro : {};
}

function construirCtx(deps, filtro) {
  return { deps: deps || {}, filtro: normalizarFiltro(filtro) };
}

/** Tarifa CLP por m3 inyectable; sin default para no inventar montos. */
function resolverTarifa(ctx, accountId) {
  const d = ctx.deps || {};
  if (typeof d.tarifa === 'number') return d.tarifa;
  if (typeof d.tarifaDe === 'function') {
    try { return d.tarifaDe(accountId); } catch (_e) { return undefined; }
  }
  if (isTarifas(d.tarifas) && d.tarifas[accountId] !== undefined) {
    return d.tarifas[accountId];
  }
  return undefined;
}

function isTarifas(v) {
  return esObjeto(v);
}

/** Cuentas conocidas: del filtro, de deps.cuentas, de la ingesta o de la bandeja. */
function idsDeCuentas(ctx) {
  const f = ctx.filtro || {};
  const d = ctx.deps || {};
  const set = new Set();
  const agregar = (v) => {
    if (v !== undefined && v !== null && v !== '') set.add(String(v));
  };

  agregar(f.accountId);

  if (Array.isArray(d.cuentas)) for (const c of d.cuentas) agregar(c);

  const ing = d.ingesta;
  if (ing) {
    if (Array.isArray(ing.cuentas)) for (const c of ing.cuentas) agregar(c);
    else if (typeof ing.cuentas === 'function') {
      try {
        const cs = ing.cuentas();
        if (Array.isArray(cs)) for (const c of cs) agregar(c);
      } catch (_e) { /* ignora */ }
    }
  }

  const band = d.bandeja;
  if (band && typeof band.listar === 'function') {
    try {
      const items = band.listar();
      if (Array.isArray(items)) {
        for (const item of items) if (item) agregar(item.accountId);
      }
    } catch (_e) { /* ignora */ }
  }

  return Array.from(set);
}

/** Lecturas filtradas por accountId (y periodo si viene, vía takenAt). */
function filtrarLecturas(lecturas, filtro) {
  const f = filtro || {};
  return lecturas.filter((r) => {
    if (!r) return false;
    if (f.accountId !== undefined && f.accountId !== null
        && String(r.accountId) !== String(f.accountId)) return false;
    return true;
  });
}

/** Todas las lecturas disponibles, sin duplicar por readingId. */
function todasLasLecturas(ctx) {
  const d = ctx.deps || {};
  const f = ctx.filtro || {};
  const ing = d.ingesta;
  if (!ing) return [];

  if (typeof ing.listarTodo === 'function') {
    try {
      const r = ing.listarTodo();
      if (Array.isArray(r)) return filtrarLecturas(r, f);
    } catch (_e) { /* sigue */ }
  }

  const cuentas = idsDeCuentas(ctx);
  const out = [];
  const vistos = new Set();

  if (cuentas.length === 0 && typeof ing.listar === 'function') {
    // Fakes que devuelven todo al llamar sin argumento.
    try {
      const r = ing.listar();
      if (Array.isArray(r)) return filtrarLecturas(r, f);
    } catch (_e) { /* ignora */ }
  }

  for (const cuenta of cuentas) {
    if (!ing || typeof ing.listar !== 'function') break;
    let lecturas;
    try { lecturas = ing.listar(cuenta); } catch (_e) { lecturas = []; }
    if (!Array.isArray(lecturas)) continue;
    for (const r of lecturas) {
      if (!r) continue;
      const key = r.readingId !== undefined && r.readingId !== null
        ? 'R:' + String(r.readingId)
        : 'K:' + String(r.accountId) + '\u0000' + String(r.captureId) + '\u0000' + String(r.takenAt);
      if (vistos.has(key)) continue;
      vistos.add(key);
      out.push(r);
    }
  }

  return filtrarLecturas(out, f);
}

function compararPorTakenAt(a, b) {
  const ta = a && a.takenAt ? String(a.takenAt) : '';
  const tb = b && b.takenAt ? String(b.takenAt) : '';
  if (ta < tb) return -1;
  if (ta > tb) return 1;
  return 0;
}

function agruparLecturasPorCuenta(lecturas) {
  const porCuenta = new Map();
  for (const r of lecturas) {
    if (!r || r.accountId === undefined || r.accountId === null) continue;
    const k = String(r.accountId);
    if (!porCuenta.has(k)) porCuenta.set(k, []);
    porCuenta.get(k).push(r);
  }
  return porCuenta;
}

/** Casos disponibles (casos store, o items de la bandeja), sin duplicar. */
function todosLosCasos(ctx) {
  const d = ctx.deps || {};
  const out = [];
  const vistos = new Set();
  const push = (c) => {
    if (!c || c.caseId === undefined || c.caseId === null) return;
    const k = String(c.caseId);
    if (vistos.has(k)) return;
    vistos.add(k);
    out.push(c);
  };

  const casos = d.casos;
  if (casos && typeof casos.listarTodo === 'function') {
    try {
      const cs = casos.listarTodo();
      if (Array.isArray(cs)) for (const c of cs) push(c);
    } catch (_e) { /* sigue */ }
  }
  if (out.length === 0 && casos && typeof casos.listar === 'function') {
    for (const cuenta of idsDeCuentas(ctx)) {
      let cs;
      try { cs = casos.listar(cuenta); } catch (_e) { cs = null; }
      if (Array.isArray(cs)) for (const c of cs) push(c);
    }
  }
  if (out.length === 0 && d.bandeja && typeof d.bandeja.listar === 'function') {
    try {
      const items = d.bandeja.listar();
      if (Array.isArray(items)) for (const it of items) push(it);
    } catch (_e) { /* ignora */ }
  }
  return out;
}

/** Canales de un caso: de events[].channel o del arreglo `canales`. */
function canalesDeCaso(caso) {
  const set = new Set();
  if (caso && Array.isArray(caso.events)) {
    for (const e of caso.events) {
      if (e && e.channel !== undefined && e.channel !== null) set.add(String(e.channel));
    }
  }
  if (caso && Array.isArray(caso.canales)) {
    for (const c of caso.canales) {
      if (c !== undefined && c !== null) set.add(String(c));
    }
  }
  if (caso && typeof caso.channel === 'string') set.add(caso.channel);
  return set;
}

// ---------------------------------------------------------------------------
// Cálculos de métricas
// ---------------------------------------------------------------------------

function calcularCapturasPendientesRevision(ctx) {
  const lecturas = todasLasLecturas(ctx);
  let total = 0;
  for (const r of lecturas) {
    if (r && esObjeto(r.evidence) && r.evidence.legible === false) total += 1;
  }
  return total;
}

function calcularCargosEmitidos(ctx) {
  const f = ctx.filtro || {};
  const porCuenta = agruparLecturasPorCuenta(todasLasLecturas(ctx));
  let total = 0;

  for (const [accountId, lecturas] of porCuenta) {
    const ordenadas = lecturas.slice().sort(compararPorTakenAt);
    for (let i = 1; i < ordenadas.length; i += 1) {
      const anterior = ordenadas[i - 1];
      const actual = ordenadas[i];
      if (!esLegible(anterior) || !esLegible(actual)) continue;
      const res = calcularCargo(anterior, actual, resolverTarifa(ctx, accountId));
      if (!res || res.ok !== true) continue;
      if (f.periodo !== undefined && f.periodo !== null
          && String(f.periodo) !== res.periodo) continue;
      total += 1;
    }
  }
  return total;
}

function calcularReclamosPorCanal(ctx) {
  const casos = todosLosCasos(ctx);
  const conteo = { whatsapp: 0, sip: 0 };
  for (const caso of casos) {
    const canales = canalesDeCaso(caso);
    if (canales.has('whatsapp')) conteo.whatsapp += 1;
    if (canales.has('sip')) conteo.sip += 1;
  }
  return conteo;
}

function calcularConsumoPorCuenta(ctx) {
  const lecturas = todasLasLecturas(ctx);
  const acumulado = {};
  for (const r of lecturas) {
    if (!r || r.accountId === undefined || r.accountId === null) continue;
    const valor = Number(r.value);
    if (!Number.isFinite(valor)) continue;
    const k = String(r.accountId);
    acumulado[k] = (acumulado[k] || 0) + valor;
  }
  return acumulado;
}

function calcularSalidasPendientes(ctx) {
  const band = ctx.deps ? ctx.deps.bandeja : null;
  if (!band) return 0;

  if (typeof band.metricas === 'function') {
    try {
      const m = band.metricas();
      if (m && Number.isFinite(m.salidasPendientes)) return m.salidasPendientes;
    } catch (_e) { /* sigue */ }
  }

  if (typeof band.listar === 'function') {
    let total = 0;
    try {
      const items = band.listar();
      if (Array.isArray(items)) {
        for (const item of items) {
          const salidas = item && Array.isArray(item.salidas) ? item.salidas : [];
          for (const s of salidas) {
            if (s && (s.estado === 'pendiente' || s.estado === 'fallido')) total += 1;
          }
        }
      }
    } catch (_e) { /* ignora */ }
    return total;
  }
  return 0;
}

// ---------------------------------------------------------------------------
// Catálogo de métricas permitidas (whitelist; nada fuera de esto se calcula)
// ---------------------------------------------------------------------------

const METRICAS = [
  {
    nombre: 'capturas_pendientes_revision',
    descripcion: 'Lecturas con evidencia no legible (pendientes de revisión).',
    calcular: calcularCapturasPendientesRevision
  },
  {
    nombre: 'cargos_emitidos',
    descripcion: 'Cargos calculables con dos lecturas legibles consecutivas por cuenta; filtro `periodo` (YYYY-MM) opcional.',
    calcular: calcularCargosEmitidos
  },
  {
    nombre: 'reclamos_por_canal',
    descripcion: 'Casos de reclamo contados por canal (whatsapp/sip).',
    calcular: calcularReclamosPorCanal
  },
  {
    nombre: 'consumo_por_cuenta',
    descripcion: 'Suma de m3 de las lecturas por cuenta.',
    calcular: calcularConsumoPorCuenta
  },
  {
    nombre: 'salidas_pendientes',
    descripcion: 'Salidas pendientes/reintentables en el outbox de la bandeja.',
    calcular: calcularSalidasPendientes
  }
];

// Palabras clave por métrica (puntaje determinista; no se exponen en el catálogo).
const CLAVES = {
  capturas_pendientes_revision: {
    captura: 3, capturas: 3, revision: 1, pendiente: 1, pendientes: 1,
    ilegible: 2, ilegibles: 2, foto: 1, fotos: 1, legible: 1
  },
  cargos_emitidos: {
    cargo: 3, cargos: 3, emitido: 2, emitidos: 2, facturado: 2,
    facturacion: 2, factura: 2, cobro: 2, cobros: 2, monto: 1, montos: 1, tarifa: 1
  },
  reclamos_por_canal: {
    reclamo: 3, reclamos: 3, caso: 2, casos: 2, canal: 2, canales: 2,
    whatsapp: 2, sip: 2, queja: 2, quejas: 2, llamada: 1, llamadas: 1
  },
  consumo_por_cuenta: {
    consumo: 3, consumos: 3, m3: 3, metros: 2, cubico: 2, cubicos: 2,
    agua: 1, cuenta: 1, cuentas: 1
  },
  salidas_pendientes: {
    salida: 3, salidas: 3, outbox: 3, envio: 2, envios: 2, enviar: 2,
    mensaje: 1, mensajes: 1, respuesta: 1, respuestas: 1,
    pendiente: 1, pendientes: 1
  }
};

/** Normaliza a minúsculas sin acentos y tokeniza por no-alfanumérico. */
function normalizarTexto(texto) {
  return String(texto === undefined || texto === null ? '' : texto)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function tokenizar(texto) {
  const normalizado = normalizarTexto(texto);
  return normalizado ? normalizado.split(' ') : [];
}

function puntajeDe(metricName, tokens) {
  const claves = CLAVES[metricName] || {};
  let puntaje = 0;
  for (const token of tokens) {
    if (claves[token]) puntaje += claves[token];
  }
  return puntaje;
}

// ---------------------------------------------------------------------------
// API pública
// ---------------------------------------------------------------------------

/**
 * Crea el panel BI con dependencias inyectadas.
 *
 * @param {object} deps
 * @param {object} [deps.ingesta] lectura de lecturas (listar/listarTodo).
 * @param {object} [deps.casos]   store de casos (listar/listarTodo).
 * @param {object} [deps.bandeja] bandeja del operador (metricas/listar).
 * @param {number|Function|object} [deps.tarifa] tarifa CLP por m3.
 * @returns {{preguntar:Function, metricas:Function, ejecutar:Function}}
 */
function crearBI(deps) {
  const d = deps || {};

  /**
   * Resuelve una pregunta de texto a UNA métrica del catálogo (determinista,
   * sin modelo ni SQL) y devuelve su resultado.
   *
   * @param {string} texto
   * @param {object} [filtro]
   * @returns {{metrica:string|null, filtros:object, resultado:*, fuente:string, mensaje?:string}}
   */
  function preguntar(texto, filtro) {
    const filtros = normalizarFiltro(filtro);
    let tokens = [];
    try {
      tokens = tokenizar(texto);
    } catch (_e) {
      // Texto con toString/valor hostil: no hay métrica, nunca lanza.
      tokens = [];
    }

    let elegida = null;
    let mejorPuntaje = 0;
    for (const metrica of METRICAS) {
      const puntaje = puntajeDe(metrica.nombre, tokens);
      if (puntaje > mejorPuntaje) {
        mejorPuntaje = puntaje;
        elegida = metrica;
      }
    }

    if (!elegida || mejorPuntaje <= 0) {
      return {
        metrica: null,
        filtros,
        resultado: null,
        fuente: 'sin_metrica',
        mensaje: 'No puedo calcular eso'
      };
    }

    let resultado = null;
    try {
      resultado = elegida.calcular(construirCtx(d, filtros));
    } catch (_e) {
      resultado = null;
    }

    return {
      metrica: elegida.nombre,
      filtros,
      resultado,
      fuente: 'catalogo'
    };
  }

  /** Catálogo permitido: nombres y descripciones. */
  function metricas() {
    return METRICAS.map((m) => ({ nombre: m.nombre, descripcion: m.descripcion }));
  }

  /** Ejecuta una métrica por nombre; null si no existe o si falla. */
  function ejecutar(nombre, filtro) {
    const metrica = METRICAS.find((m) => m.nombre === nombre);
    if (!metrica) return null;
    try {
      return metrica.calcular(construirCtx(d, normalizarFiltro(filtro)));
    } catch (_e) {
      return null;
    }
  }

  return { preguntar, metricas, ejecutar };
}

module.exports = { crearBI, METRICAS };
