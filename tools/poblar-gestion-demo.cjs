#!/usr/bin/env node
'use strict';

/**
 * AlCubico — semilla sintética para los paneles de administración de suministros
 * (Control de lecturas y Cobranza, /api/admin/gestion/*) y la oficina virtual.
 *
 * Genera SQL idempotente con 12 suministros sintéticos (WX-880201..WX-880212),
 * sus lecturas y documentos en varios meses con estados distintos, y algunos
 * casos con folio. El script es solo un generador: no se conecta a ninguna base
 * ni aplica nada; aplicar el SQL es decisión humana.
 *
 *   node tools/poblar-gestion-demo.cjs         dry run: resumen, sin SQL
 *   node tools/poblar-gestion-demo.cjs --sql   SQL completo por stdout
 *
 * Reglas de la semilla:
 *   - Espacio exclusivo nuevo: WX-880201..WX-880212. No toca WX-000001, ni
 *     WX-000002/000009/000014/000021 (db/seed.sql), ni WX-854859
 *     (fixtures/oficina), ni WX-890101..WX-890112.
 *   - Conservador contra colisiones: emite únicamente INSERT. Si una fila
 *     preexistente pisa un id de la semilla y no coincide con su contenido
 *     exacto (marca de procedencia: nombre, dirección, medidor y tarifa), el
 *     SQL aborta con error y no modifica nada (fail closed).
 *   - Idempotente: re-aplicar no duplica (ON CONFLICT DO NOTHING). Determinista:
 *     fecha de referencia fija, sin now().
 *   - Sin clientes reales, sin contraseñas, sin usuarios de acceso y sin
 *     conversaciones ficticias: no inserta ningún case_event (solo valen
 *     conversaciones reales) y los casos se crean sin eventos.
 *   - Demo solamente: no aplicar en producción.
 */

// Fecha de referencia determinista: los vencimientos se calibran contra esta
// fecha y el SQL nunca llama a now(). El panel de cobranza sí usa now() para
// marcar "vencida" en tiempo de consulta; ver docs/SEMILLA-GESTION.md.
const REF = '2026-12-06';

// Tarifa demo (mismos valores por m³ que fixtures/oficina/cuenta.json).
const TARIFAS = Object.freeze({
  cargoFijoClp: 1260,
  aguaPotableClpM3: 617,
  recoleccionClpM3: 458,
  tratamientoClpM3: 312
});
const SUMA_M3_CLP = TARIFAS.aguaPotableClpM3 + TARIFAS.recoleccionClpM3 + TARIFAS.tratamientoClpM3; // 1387

// Espacios de cuentas ajenos que esta semilla nunca toca ni pisa.
const ESPACIO_AJENO = Object.freeze([
  'WX-000001',                                                       // fixtures/index.json
  'WX-000002', 'WX-000009', 'WX-000014', 'WX-000021',               // db/seed.sql
  'WX-854859',                                                       // fixtures/oficina
  ...Array.from({ length: 12 }, (_, i) => `WX-8901${String(i + 1).padStart(2, '0')}`) // WX-890101..WX-890112
]);

// 12 suministros sintéticos. lecturas: [mes, valor del medidor en m³] y un
// tercer elemento false para evidencia ilegible. pagos: estado de pago del
// documento de cada mes emitible (meses sin documento no aparecen).
// El documento de un mes se emite solo si la lectura y la anterior son
// legibles y el medidor avanza (la misma diferencia que calcula el panel).
const SUMINISTROS = [
  {
    id: 'WX-880201', nombre: 'Suministro Demo Gestión Uno', direccion: 'Pasaje Demo Manantial 201',
    medidor: 'SEM-880201', tarifa: 'residencial',
    lecturas: [['2026-06', 1000], ['2026-07', 1018], ['2026-08', 1036], ['2026-09', 1053], ['2026-10', 1072], ['2026-11', 1091], ['2026-12', 1109]],
    pagos: { '2026-07': 'paid', '2026-08': 'paid', '2026-09': 'paid', '2026-10': 'paid', '2026-11': 'paid', '2026-12': 'paid' }
  },
  {
    id: 'WX-880202', nombre: 'Suministro Demo Gestión Dos', direccion: 'Calle Demo Nogales 202',
    medidor: 'SEM-880202', tarifa: 'residencial',
    lecturas: [['2026-06', 1222], ['2026-07', 1240], ['2026-08', 1258], ['2026-09', 1275], ['2026-10', 1297], ['2026-11', 1315], ['2026-12', 1333]],
    // Morosa: octubre vencida a la fecha de referencia; noviembre y diciembre impagas no vencidas.
    pagos: { '2026-07': 'paid', '2026-08': 'paid', '2026-09': 'paid', '2026-10': 'unpaid', '2026-11': 'unpaid', '2026-12': 'unpaid' }
  },
  {
    id: 'WX-880203', nombre: 'Suministro Demo Gestión Tres', direccion: 'Pasaje Demo Cipreses 203',
    medidor: 'SEM-880203', tarifa: 'residencial',
    // Noviembre ilegible: ese mes y el siguiente no emiten documento (regla demo V4).
    lecturas: [['2026-06', 794], ['2026-07', 810], ['2026-08', 824], ['2026-09', 841], ['2026-10', 859], ['2026-11', 0, false], ['2026-12', 892]],
    pagos: { '2026-07': 'paid', '2026-08': 'paid', '2026-09': 'paid', '2026-10': 'paid' }
  },
  {
    id: 'WX-880204', nombre: 'Suministro Demo Gestión Cuatro', direccion: 'Calle Demo Vertiente 204',
    medidor: 'SEM-880204', tarifa: 'residencial',
    // Retroceso en septiembre: sin documento ese mes; octubre factura contra la lectura retrocedida.
    lecturas: [['2026-06', 580], ['2026-07', 596], ['2026-08', 612], ['2026-09', 598], ['2026-10', 620], ['2026-11', 639], ['2026-12', 655]],
    pagos: { '2026-07': 'paid', '2026-08': 'paid', '2026-10': 'paid', '2026-11': 'paid', '2026-12': 'unpaid' }
  },
  {
    id: 'WX-880205', nombre: 'Suministro Demo Gestión Cinco', direccion: 'Pasaje Demo Quillayes 205',
    medidor: 'SEM-880205', tarifa: 'residencial',
    // Suministro nuevo: primera lectura en septiembre (sin base), factura desde octubre.
    lecturas: [['2026-09', 0], ['2026-10', 14], ['2026-11', 29], ['2026-12', 41]],
    pagos: { '2026-10': 'paid', '2026-11': 'paid', '2026-12': 'unknown' }
  },
  {
    id: 'WX-880206', nombre: 'Suministro Demo Gestión Seis', direccion: 'Calle Demo Industriales 206',
    medidor: 'SEM-880206', tarifa: 'comercial',
    lecturas: [['2026-06', 2110], ['2026-07', 2155], ['2026-08', 2197], ['2026-09', 2246], ['2026-10', 2295], ['2026-11', 2341], ['2026-12', 2390]],
    pagos: { '2026-07': 'paid', '2026-08': 'paid', '2026-09': 'paid', '2026-10': 'paid', '2026-11': 'unknown', '2026-12': 'unknown' }
  },
  {
    id: 'WX-880207', nombre: 'Suministro Demo Gestión Siete', direccion: 'Pasaje Demo Comunidades 207',
    medidor: 'SEM-880207', tarifa: 'Servicio colectivo',
    lecturas: [['2026-06', 3020], ['2026-07', 3082], ['2026-08', 3141], ['2026-09', 3200], ['2026-10', 3268], ['2026-11', 3330], ['2026-12', 3395]],
    // Deuda acumulada: septiembre y octubre vencidas a la fecha de referencia.
    pagos: { '2026-07': 'paid', '2026-08': 'paid', '2026-09': 'unpaid', '2026-10': 'unpaid', '2026-11': 'unpaid', '2026-12': 'unpaid' }
  },
  {
    id: 'WX-880208', nombre: 'Suministro Demo Gestión Ocho', direccion: 'Calle Demo Robles 208',
    medidor: 'SEM-880208', tarifa: 'residencial',
    lecturas: [['2026-06', 910], ['2026-07', 928], ['2026-08', 947], ['2026-09', 966], ['2026-10', 985], ['2026-11', 1004], ['2026-12', 1023]],
    pagos: { '2026-07': 'paid', '2026-08': 'paid', '2026-09': 'paid', '2026-10': 'paid', '2026-11': 'paid', '2026-12': 'unpaid' }
  },
  {
    id: 'WX-880209', nombre: 'Suministro Demo Gestión Nueve', direccion: 'Pasaje Demo Truenos 209',
    medidor: 'SEM-880209', tarifa: 'residencial',
    // Diciembre ilegible: sin documento y con caso de relectura abierto.
    lecturas: [['2026-06', 470], ['2026-07', 485], ['2026-08', 501], ['2026-09', 517], ['2026-10', 534], ['2026-11', 551], ['2026-12', 0, false]],
    pagos: { '2026-07': 'paid', '2026-08': 'paid', '2026-09': 'paid', '2026-10': 'paid', '2026-11': 'paid' }
  },
  {
    id: 'WX-880210', nombre: 'Suministro Demo Gestión Diez', direccion: 'Calle Demo Talleres 210',
    medidor: 'SEM-880210', tarifa: 'comercial',
    // Retroceso en agosto y pagos recientes por confirmar.
    lecturas: [['2026-06', 1450], ['2026-07', 1468], ['2026-08', 1459], ['2026-09', 1482], ['2026-10', 1500], ['2026-11', 1519], ['2026-12', 1537]],
    pagos: { '2026-07': 'paid', '2026-09': 'paid', '2026-10': 'paid', '2026-11': 'unknown', '2026-12': 'unknown' }
  },
  {
    id: 'WX-880211', nombre: 'Suministro Demo Gestión Once', direccion: 'Pasaje Demo Peumos 211',
    medidor: 'SEM-880211', tarifa: 'residencial',
    // Consumo cero en noviembre: el documento queda solo en el cargo fijo.
    lecturas: [['2026-06', 720], ['2026-07', 735], ['2026-08', 751], ['2026-09', 766], ['2026-10', 781], ['2026-11', 781], ['2026-12', 796]],
    pagos: { '2026-07': 'paid', '2026-08': 'paid', '2026-09': 'paid', '2026-10': 'paid', '2026-11': 'paid', '2026-12': 'paid' }
  },
  {
    id: 'WX-880212', nombre: 'Suministro Demo Gestión Doce', direccion: 'Calle Demo Condominios 212',
    medidor: 'SEM-880212', tarifa: 'Servicio colectivo',
    lecturas: [['2026-06', 2610], ['2026-07', 2664], ['2026-08', 2719], ['2026-09', 2777], ['2026-10', 2836], ['2026-11', 2895], ['2026-12', 2954]],
    pagos: { '2026-07': 'paid', '2026-08': 'paid', '2026-09': 'paid', '2026-10': 'paid', '2026-11': 'unknown', '2026-12': 'unpaid' }
  }
];

// Casos (reclamos) de la muestra: cada uno lleva su folio (case_id) y, cuando
// corresponde, el folio del documento en el asunto. SIN eventos: no se inserta
// ningún case_event, ni web ni interno, porque solo valen conversaciones reales.
const CASOS = [
  {
    id: 'C-202611-880203', cuenta: 'WX-880203',
    asunto: 'Lectura ilegible del período 2026-11 (muestra demo)',
    clave: 'lectura ilegible 2026-11 muestra', estado: 'open', cargoBloqueado: true,
    abierto: '2026-11-02T10:30:00Z'
  },
  {
    id: 'C-202612-880209', cuenta: 'WX-880209',
    asunto: 'Relectura por foto ilegible (muestra demo)',
    clave: 'relectura foto ilegible muestra', estado: 'in_progress', cargoBloqueado: true,
    abierto: '2026-12-02T11:15:00Z'
  },
  {
    id: 'C-202610-880212', cuenta: 'WX-880212',
    asunto: 'Consulta por el documento DEMO-AL3-09-880212 (muestra demo)',
    clave: 'consulta documento demo-al3-09-880212', estado: 'resolved', cargoBloqueado: false,
    abierto: '2026-10-02T09:40:00Z'
  }
];

function mesSiguiente(mes) {
  const [anio, mesNum] = mes.split('-').map(Number);
  const total = anio * 12 + (mesNum - 1) + 1;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
}

function kindDeTarifa(tarifa) {
  return tarifa === 'residencial' ? 'boleta' : 'factura';
}

function prefijoFolio(kind) {
  return kind === 'boleta' ? 'AL3B' : 'AL3';
}

// Folio con marca visible de muestra: DEMO-<prefijo>-<MM>-<cuenta>.
function folioDe(kind, mes, cuentaId) {
  return `DEMO-${prefijoFolio(kind)}-${mes.slice(5)}-${cuentaId.slice(3)}`;
}

function normalizarLecturas(cuenta) {
  return cuenta.lecturas
    .map(([mes, valor, legible]) => ({ mes, valor, legible: legible !== false }))
    .sort((a, b) => (a.mes < b.mes ? -1 : 1));
}

// Documentos emitibles: mes con lectura y anterior legibles y medidor avanzando.
function mesesEmitibles(lecturas) {
  const emitibles = [];
  for (let i = 1; i < lecturas.length; i += 1) {
    const previa = lecturas[i - 1];
    const actual = lecturas[i];
    if (previa.legible && actual.legible && actual.valor >= previa.valor) {
      emitibles.push({ mes: actual.mes, volumen: actual.valor - previa.valor });
    }
  }
  return emitibles;
}

function construirSemilla() {
  const cuentas = SUMINISTROS.map((suministro) => {
    const lecturas = normalizarLecturas(suministro);
    return { ...suministro, lecturas };
  });

  const lecturas = cuentas.flatMap((cuenta) => cuenta.lecturas.map((l) => ({
    readingId: `R-${l.mes.replace('-', '')}-${cuenta.id.slice(3)}`,
    cuenta: cuenta.id,
    mes: l.mes,
    takenAt: `${l.mes}-01T10:00:00Z`,
    valor: l.valor,
    unidad: 'm3',
    legible: l.legible
  })));

  const documentos = cuentas.flatMap((cuenta) => mesesEmitibles(cuenta.lecturas).map(({ mes, volumen }) => {
    const kind = kindDeTarifa(cuenta.tarifa);
    const total = TARIFAS.cargoFijoClp + volumen * SUMA_M3_CLP;
    return {
      cuenta: cuenta.id,
      kind,
      folio: folioDe(kind, mes, cuenta.id),
      periodo: `${mes}-01`,
      vencimiento: `${mesSiguiente(mes)}-20`,
      volumen,
      servicioClp: total,
      totalClp: total,
      estadoPago: cuenta.pagos[mes]
    };
  }));

  const casos = CASOS.map((caso) => ({ ...caso, eventos: [] }));

  const semilla = { ref: REF, cuentas, lecturas, documentos, casos };
  verificar(semilla);
  return semilla;
}

// Validación de la propia semilla: cualquier inconsistencia aborta el generador.
function verificar(semilla) {
  const fallar = (mensaje) => { throw new Error(`semilla inválida: ${mensaje}`); };

  if (semilla.cuentas.length !== 12) fallar('se esperaban exactamente 12 suministros');
  const ids = semilla.cuentas.map((c) => c.id);
  if (new Set(ids).size !== ids.length) fallar('ids de cuenta repetidos');
  for (const id of ids) {
    if (!/^WX-[0-9]{6}$/.test(id)) fallar(`id de cuenta fuera de formato: ${id}`);
    if (!/^WX-8802(0[1-9]|1[0-2])$/.test(id)) fallar(`id fuera del espacio exclusivo WX-880201..WX-880212: ${id}`);
    if (ESPACIO_AJENO.includes(id)) fallar(`colisión con espacio ajeno: ${id}`);
  }

  const readingIds = new Set();
  for (const l of semilla.lecturas) {
    if (!/^R-[0-9]{6}-[0-9]{6}$/.test(l.readingId)) fallar(`readingId fuera de formato: ${l.readingId}`);
    if (!l.readingId.endsWith(l.cuenta.slice(3)) || l.readingId.slice(2, 8) !== l.mes.replace('-', '')) {
      fallar(`readingId no refleja cuenta/mes: ${l.readingId}`);
    }
    if (readingIds.has(l.readingId)) fallar(`readingId repetido: ${l.readingId}`);
    readingIds.add(l.readingId);
    if (!Number.isInteger(l.valor) || l.valor < 0) fallar(`valor de lectura inválido en ${l.readingId}`);
    if (l.unidad !== 'm3') fallar(`unidad distinta de m3 en ${l.readingId}`);
    if (l.takenAt !== `${l.mes}-01T10:00:00Z`) fallar(`takenAt no determinista en ${l.readingId}`);
  }

  const folios = new Set();
  for (const cuenta of semilla.cuentas) {
    const emitibles = mesesEmitibles(cuenta.lecturas).map((e) => e.mes);
    const declarados = Object.keys(cuenta.pagos);
    const faltan = emitibles.filter((m) => !declarados.includes(m));
    const sobran = declarados.filter((m) => !emitibles.includes(m));
    if (faltan.length || sobran.length) {
      fallar(`${cuenta.id}: pagos declarados ${JSON.stringify(declarados)} != meses emitibles ${JSON.stringify(emitibles)}`);
    }
  }
  for (const d of semilla.documentos) {
    const esperado = TARIFAS.cargoFijoClp + d.volumen * SUMA_M3_CLP;
    if (d.totalClp !== esperado || d.servicioClp !== esperado) {
      fallar(`importe que no cuadra en ${d.cuenta} ${d.folio}: ${d.totalClp} != ${esperado}`);
    }
    if (!/^(\d{4})-(0[1-9]|1[0-2])-01$/.test(d.periodo)) fallar(`periodo sin día 1 en ${d.folio}`);
    if (d.vencimiento !== `${mesSiguiente(d.periodo.slice(0, 7))}-20`) fallar(`vencimiento incorrecto en ${d.folio}`);
    if (!['paid', 'unpaid', 'unknown'].includes(d.estadoPago)) fallar(`estado de pago inválido en ${d.folio}`);
    if (!['boleta', 'factura'].includes(d.kind)) fallar(`kind inválido en ${d.folio}`);
    if (folios.has(`${d.cuenta}/${d.kind}/${d.folio}`)) fallar(`folio repetido: ${d.folio}`);
    folios.add(`${d.cuenta}/${d.kind}/${d.folio}`);
  }

  const claves = new Set();
  for (const caso of semilla.casos) {
    if (!/^C-[0-9]{6}-[0-9]{6}$/.test(caso.id)) fallar(`caseId fuera de formato: ${caso.id}`);
    if (!ids.includes(caso.cuenta)) fallar(`caso con cuenta desconocida: ${caso.id}`);
    if (claves.has(`${caso.cuenta}/${caso.clave}`)) fallar(`subject_key repetido: ${caso.clave}`);
    claves.add(`${caso.cuenta}/${caso.clave}`);
    if (!['open', 'in_progress', 'resolved'].includes(caso.estado)) fallar(`estado de caso inválido: ${caso.id}`);
    if (!caso.asunto.includes('(muestra demo)')) fallar(`asunto sin marca de muestra: ${caso.id}`);
    if (caso.eventos.length) fallar(`la semilla no crea eventos (solo conversaciones reales): ${caso.id}`);
  }
  for (const d of semilla.documentos) {
    if (!d.folio.startsWith('DEMO-')) fallar(`folio sin marca de muestra: ${d.folio}`);
  }
  for (const c of semilla.cuentas) {
    if (!c.nombre.includes('Demo')) fallar(`nombre sin marca de muestra: ${c.id}`);
    if (!c.medidor.startsWith('SEM-')) fallar(`medidor sin marca de muestra: ${c.id}`);
  }
}

// ---------------------------------------------------------------------------
// Generación de SQL
// ---------------------------------------------------------------------------

function sqlTexto(valor) {
  return `'${String(valor).replace(/'/g, "''")}'`;
}

function resumen(semilla) {
  const resultados = new Map();
  for (const cuenta of semilla.cuentas) {
    cuenta.lecturas.forEach((cur, i) => {
      const prev = i > 0 ? cuenta.lecturas[i - 1] : null;
      const resultado = !cur.legible ? 'ilegible'
        : !prev || !prev.legible ? 'sin_base'
        : cur.valor < prev.valor ? 'retroceso' : 'comparable';
      resultados.set(resultado, (resultados.get(resultado) || 0) + 1);
    });
  }
  const pagos = new Map();
  let vencidos = 0;
  for (const d of semilla.documentos) {
    pagos.set(d.estadoPago, (pagos.get(d.estadoPago) || 0) + 1);
    if (d.estadoPago === 'unpaid' && d.vencimiento < REF) vencidos += 1;
  }
  const kinds = new Map(semilla.documentos.map((d) => [d.kind, 0]));
  for (const d of semilla.documentos) kinds.set(d.kind, kinds.get(d.kind) + 1);
  const meses = [...new Set(semilla.lecturas.map((l) => l.mes))].sort();
  const primera = semilla.cuentas[0].id;
  const ultima = semilla.cuentas[semilla.cuentas.length - 1].id;
  const lista = (mapa) => [...mapa.entries()].map(([k, v]) => `${k} ${v}`).join(', ');
  return [
    'poblar-gestion-demo — semilla sintética de gestión (AlCubico)',
    'Modo: dry run (no se conecta a ninguna base; usa --sql para emitir el SQL).',
    '',
    `Espacio exclusivo nuevo: ${primera}..${ultima} (${semilla.cuentas.length} suministros sintéticos).`,
    'Espacios ajenos que no se tocan: ' + ESPACIO_AJENO.filter((id, i) => i < 6 || id === 'WX-890101').join(', ') + ' (12 cuentas WX-890101..WX-890112).',
    `Fecha de referencia determinista: ${REF} (el SQL generado no usa now()).`,
    `Lecturas: ${semilla.lecturas.length} en ${meses[0]}..${meses[meses.length - 1]} — ${lista(resultados)}.`,
    `Documentos: ${semilla.documentos.length} — ${lista(pagos)} (vencidos al ${REF}: ${vencidos}); ${lista(kinds)}; folios DEMO-*.`,
    `Casos: ${semilla.casos.length} con folio (${semilla.casos.map((c) => c.id).join(', ')}), sin eventos.`,
    `Importe de cada documento: ${TARIFAS.cargoFijoClp} + volumen × ${SUMA_M3_CLP} CLP (cargo fijo + agua +`,
    'recolección + tratamiento); el volumen es la diferencia contra la lectura anterior legible,',
    'la misma que calcula el panel de Control de lecturas.',
    'Seguridad: sin clientes reales, sin contraseñas, sin usuarios de acceso y sin conversaciones',
    'ficticias (no inserta ningún case_event). El SQL solo hace INSERT en su espacio propio y',
    'aborta (fail closed) si encuentra filas preexistentes ajenas. No aplicar en producción.',
    'Aplicación manual a la base demo local (requiere db/schema.sql y db/client-office.sql):',
    '  node tools/poblar-gestion-demo.cjs --sql | docker exec -i alcubico-demo-db psql -X -v ON_ERROR_STOP=1 -U alcubico -d alcubico',
    ''
  ].join('\n');
}

function encabezadoSQL(semilla) {
  return `-- poblar-gestion-demo.cjs — semilla sintética para los paneles de gestión de AlCubico.
-- DEMO SOLAMENTE: no aplicar en producción. Datos 100% sintéticos, sin personas reales.
-- Espacio exclusivo: ${semilla.cuentas[0].id}..${semilla.cuentas[semilla.cuentas.length - 1].id}.
-- Idempotente: re-aplicar este SQL no duplica ni modifica nada. Aborta (fail closed)
-- si alguna fila preexistente pisa un id de la semilla sin coincidir con su contenido.
-- Requiere las tablas de db/schema.sql y db/client-office.sql ya aplicadas.
-- Contenido: ${semilla.cuentas.length} cuentas, ${semilla.lecturas.length} lecturas,
-- ${semilla.documentos.length} documentos y ${semilla.casos.length} casos sin eventos
-- (ningún case_event: las conversaciones solo pueden ser reales).
`;
}

function valoresCuentas(semilla) {
  return semilla.cuentas
    .map((c) => `    (${sqlTexto(c.id)}, ${sqlTexto(c.nombre)}, ${sqlTexto(c.direccion)}, ${sqlTexto(c.medidor)}, ${sqlTexto(c.tarifa)})`)
    .join(',\n');
}

function valoresLecturas(semilla) {
  return semilla.lecturas
    .map((l) => `    (${sqlTexto(l.readingId)}, ${sqlTexto(l.cuenta)}, timestamptz ${sqlTexto(l.takenAt)}, ${l.valor}, ${sqlTexto(l.unidad)}, ${l.legible})`)
    .join(',\n');
}

function valoresDocumentos(semilla) {
  return semilla.documentos
    .map((d) => `    (${sqlTexto(d.cuenta)}, ${sqlTexto(d.kind)}, ${sqlTexto(d.folio)}, date ${sqlTexto(d.periodo)}, date ${sqlTexto(d.vencimiento)}, ${d.servicioClp}, ${d.totalClp}, ${sqlTexto(d.estadoPago)})`)
    .join(',\n');
}

function valoresDocumentosVerificacion(semilla) {
  // Igual que valoresDocumentos más la columna sin_pdf (la semilla nunca adjunta PDF).
  return semilla.documentos
    .map((d) => `    (${sqlTexto(d.cuenta)}, ${sqlTexto(d.kind)}, ${sqlTexto(d.folio)}, date ${sqlTexto(d.periodo)}, date ${sqlTexto(d.vencimiento)}, ${d.servicioClp}, ${d.totalClp}, ${sqlTexto(d.estadoPago)}, true)`)
    .join(',\n');
}

function valoresCasos(semilla) {
  return semilla.casos
    .map((c) => `    (${sqlTexto(c.id)}, ${sqlTexto(c.cuenta)}, ${sqlTexto(c.asunto)}, ${sqlTexto(c.clave)}, ${sqlTexto(c.estado)}, ${c.cargoBloqueado}, timestamptz ${sqlTexto(c.abierto)})`)
    .join(',\n');
}

function valoresClavesCasos(semilla) {
  return semilla.casos
    .map((c) => `    (${sqlTexto(c.id)}, ${sqlTexto(c.cuenta)}, ${sqlTexto(c.clave)})`)
    .join(',\n');
}

function verificacionesSQL(semilla) {
  return `-- Fail closed: si una fila preexistente pisa un id de la semilla y no coincide
-- con su contenido exacto (marca de procedencia), se aborta sin modificar nada.
DO $semilla$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.accounts AS a
    JOIN (VALUES
${valoresCuentas(semilla)}
    ) AS esperado(account_id, name, address, meter, tariff) USING (account_id)
    WHERE a.name IS DISTINCT FROM esperado.name
       OR a.address IS DISTINCT FROM esperado.address
       OR a.meter IS DISTINCT FROM esperado.meter
       OR a.tariff IS DISTINCT FROM esperado.tariff
  ) THEN
    RAISE EXCEPTION 'poblar-gestion-demo: cuenta preexistente ajena en el espacio WX-880201..WX-880212; no se modifica nada';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.readings AS r
    JOIN (VALUES
${valoresLecturas(semilla)}
    ) AS esperado(reading_id, account_id, taken_at, value, unit, legible) USING (reading_id)
    WHERE r.account_id IS DISTINCT FROM esperado.account_id
       OR r.taken_at IS DISTINCT FROM esperado.taken_at
       OR r.value IS DISTINCT FROM esperado.value
       OR r.unit IS DISTINCT FROM esperado.unit
       OR r.legible IS DISTINCT FROM esperado.legible
  ) THEN
    RAISE EXCEPTION 'poblar-gestion-demo: lectura preexistente distinta a la semilla; no se modifica nada';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.client_bills AS b
    WHERE b.account_id IN (${semilla.cuentas.map((c) => sqlTexto(c.id)).join(', ')})
      AND NOT EXISTS (
        SELECT 1 FROM (VALUES
${valoresDocumentosVerificacion(semilla)}
        ) AS esperado(account_id, kind, folio, period, due_date, service_amount_clp, total_clp, payment_status, sin_pdf)
        WHERE b.account_id = esperado.account_id AND b.kind = esperado.kind AND b.folio = esperado.folio
          AND b.period = esperado.period AND b.due_date = esperado.due_date
          AND b.service_amount_clp = esperado.service_amount_clp AND b.total_clp = esperado.total_clp
          AND b.payment_status = esperado.payment_status AND (b.pdf IS NULL) = esperado.sin_pdf
      )
  ) THEN
    RAISE EXCEPTION 'poblar-gestion-demo: documento preexistente distinto a la semilla; no se modifica nada';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.cases AS c
    JOIN (VALUES
${valoresCasos(semilla)}
    ) AS esperado(case_id, account_id, subject, subject_key, status, billing_blocked, opened_at) USING (case_id)
    WHERE c.account_id IS DISTINCT FROM esperado.account_id
       OR c.subject IS DISTINCT FROM esperado.subject
       OR c.subject_key IS DISTINCT FROM esperado.subject_key
       OR c.status IS DISTINCT FROM esperado.status
       OR c.billing_blocked IS DISTINCT FROM esperado.billing_blocked
       OR c.opened_at IS DISTINCT FROM esperado.opened_at
  ) THEN
    RAISE EXCEPTION 'poblar-gestion-demo: caso preexistente distinto a la semilla; no se modifica nada';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.cases AS c
    JOIN (VALUES
${valoresClavesCasos(semilla)}
    ) AS esperado(case_id, account_id, subject_key)
      ON c.account_id = esperado.account_id AND c.subject_key = esperado.subject_key
    WHERE c.case_id <> esperado.case_id
  ) THEN
    RAISE EXCEPTION 'poblar-gestion-demo: ya existe un caso ajeno con el mismo tema en una cuenta de la semilla; no se modifica nada';
  END IF;
END
$semilla$;
`;
}

function generarSQL(semilla) {
  return [
    encabezadoSQL(semilla),
    'BEGIN;',
    '',
    verificacionesSQL(semilla),
    `-- 12 suministros sintéticos (espacio exclusivo; ON CONFLICT: no pisa lo existente).
INSERT INTO public.accounts (account_id, name, address, meter, tariff) VALUES
${valoresCuentas(semilla)}
ON CONFLICT (account_id) DO NOTHING;
`,
    `-- Lecturas por mes (ilegibles con evidencia no legible).
INSERT INTO public.readings (reading_id, account_id, taken_at, value, unit, legible) VALUES
${valoresLecturas(semilla)}
ON CONFLICT (reading_id) DO NOTHING;
`,
    `-- Documentos: total = cargo fijo + volumen × tarifa por m³; sin PDF (columna pdf queda NULL).
INSERT INTO public.client_bills (account_id, kind, folio, period, due_date, service_amount_clp, total_clp, payment_status) VALUES
${valoresDocumentos(semilla)}
ON CONFLICT (account_id, kind, folio) DO NOTHING;
`,
    `-- Casos con folio (case_id), marcados como muestra y SIN eventos: la semilla
-- no inserta ningún case_event porque solo valen conversaciones reales.
INSERT INTO public.cases (case_id, account_id, subject, subject_key, status, billing_blocked, opened_at) VALUES
${valoresCasos(semilla)}
ON CONFLICT (case_id) DO NOTHING;
`,
    'COMMIT;',
    ''
  ].join('\n');
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

const USO = [
  'uso: node tools/poblar-gestion-demo.cjs [--sql]',
  '  (sin argumentos)  dry run: resumen de la semilla, sin emitir SQL ni conectarse a una base',
  '  --sql             emite el SQL idempotente por stdout (aplicarlo es decisión humana)',
  '  --help            esta ayuda'
].join('\n');

function main(args) {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(USO);
    return 0;
  }
  const desconocidos = args.filter((a) => a !== '--sql');
  if (desconocidos.length) {
    console.error(`poblar-gestion-demo: argumento no reconocido: ${desconocidos.join(' ')}`);
    console.error(USO);
    return 2;
  }
  const semilla = construirSemilla();
  if (args.includes('--sql')) {
    process.stdout.write(generarSQL(semilla));
  } else {
    console.log(resumen(semilla));
  }
  return 0;
}

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`poblar-gestion-demo: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { REF, TARIFAS, ESPACIO_AJENO, construirSemilla, generarSQL, resumen };
