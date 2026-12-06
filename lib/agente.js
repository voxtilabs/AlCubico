'use strict';

/**
 * WaterX — agente de atención con Mistral (function-calling).
 *
 * Módulo CommonJS, sin dependencias externas: usa el `fetch` global si está
 * disponible (Node 18+) y recibe `fetchImpl` inyectable para pruebas.
 *
 * Principios duros:
 * - NUNCA inventar montos. El texto final se arma solo con resultados de tools.
 * - Las tools locales son puras/sin red; `ejecutarTool` es la capa testeable.
 * - Si el modelo pide una tool fuera de TOOLS, no se ejecuta: error controlado.
 *
 * Las demostraciones de datos viven en:
 * - lib/ingesta.js  → lecturas por cuenta (evidence.legible).
 * - lib/cargo.js    → cálculo de cargo (CLP enteros) a partir de 2 lecturas.
 * - lib/caso.js     → casos/notas (uno por accountId + subject).
 * - lib/bandeja.js  → (otra rama) no se importa aquí; se inyecta como dep.
 */

const { calcularCargo } = require('./cargo.js');

/** Catálogo de tools (contrato OpenAPI/Mistral). No se duplica a mano. */
const TOOLS = require('../contracts/mistral-tools.json');

/** Nombres permitidos, derivados del contrato (defensa en profundidad). */
const NOMBRES_TOOLS = new Set(
  TOOLS.map((t) => (t && t.function ? t.function.name : undefined)).filter(Boolean)
);

/** Máximo de llamadas al modelo por respuesta (1 tool-loop = 1 iteración). */
const MAX_ITERACIONES = 3;

/** Instrucción de sistema: el agente no estima montos, solo reporta tools. */
const SYSTEM_PROMPT =
  'Sos el agente de atención de WaterX. Respondés en español, breve y claro. ' +
  'Usás las herramientas disponibles para obtener datos reales de la cuenta. ' +
  'NUNCA inventes ni estimes montos, consumos, fechas ni estados: si una ' +
  'herramienta no devuelve el dato, decí que no está disponible o que el cargo ' +
  'queda en revisión. No modifiques montos, lecturas ni cargos.';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function crearError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function esObjeto(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Una lectura es legible si su evidencia lo marca explícitamente. */
function esLegible(lectura) {
  return Boolean(lectura && esObjeto(lectura.evidence) && lectura.evidence.legible === true);
}

/** JSON seguro para el mensaje role:'tool' (nunca lanza por ciclos/BigInt). */
function serializar(valor) {
  if (valor === undefined) return 'null';
  try {
    return JSON.stringify(valor);
  } catch (_e) {
    return JSON.stringify({ error: 'resultado_no_serializable' });
  }
}

/** Tarifa inyectable por deps; sin default para no inventar montos. */
function resolverTarifa(deps, accountId) {
  if (typeof deps.tarifa === 'number') return deps.tarifa;
  if (typeof deps.tarifaDe === 'function') return deps.tarifaDe(accountId);
  if (esObjeto(deps.tarifas) && deps.tarifas[accountId] !== undefined) {
    return deps.tarifas[accountId];
  }
  return undefined; // cargo.calcularCargo -> tarifa_invalida (nunca inventa)
}

/**
 * Parsea los argumentos de un tool_call. Acepta string JSON o el objeto ya
 * presente; ante JSON inválido devuelve {} (la tool decide qué falta).
 */
function parsearArgumentos(toolCall) {
  const raw = toolCall && toolCall.function ? toolCall.function.arguments : undefined;
  if (raw === undefined || raw === null || raw === '') return {};
  if (esObjeto(raw)) return raw;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return esObjeto(parsed) ? parsed : {};
    } catch (_e) {
      return {};
    }
  }
  return {};
}

// ---------------------------------------------------------------------------
// Tools locales (puras, sin red) — ejecutables y testeables de forma aislada
// ---------------------------------------------------------------------------

/**
 * Última lectura de la cuenta.
 * @param {{accountId?: string}} args
 * @param {{ingesta?: {listar: Function}}} deps
 * @returns {object} lectura o { error: 'sin_lecturas' }
 */
function consultarLectura(args, deps) {
  const accountId = args ? args.accountId : undefined;
  const ingesta = deps && deps.ingesta;
  const lecturas = ingesta && typeof ingesta.listar === 'function'
    ? ingesta.listar(accountId)
    : [];
  if (!Array.isArray(lecturas) || lecturas.length === 0) {
    return { error: 'sin_lecturas' };
  }
  return lecturas[lecturas.length - 1];
}

/**
 * Cargo del periodo a partir de las DOS ÚLTIMAS lecturas de la cuenta.
 * Si no hay dos, o alguna no es legible, o no hay tarifa, NUNCA inventa un
 * monto: devuelve { ok:false, razon:... }.
 * @param {{accountId?: string, periodo?: string}} args
 * @param {object} deps
 * @returns {object} resultado de cargo.calcularCargo
 */
function consultarCargo(args, deps) {
  const d = deps || {};
  const accountId = args ? args.accountId : undefined;
  const ingesta = d.ingesta;
  const lecturas = ingesta && typeof ingesta.listar === 'function'
    ? ingesta.listar(accountId)
    : [];

  if (!Array.isArray(lecturas) || lecturas.length < 2) {
    return { ok: false, razon: 'revision' };
  }

  const anterior = lecturas[lecturas.length - 2];
  const actual = lecturas[lecturas.length - 1];

  // Precedencia explícita de 'revision' sobre otras razones de calcularCargo.
  if (!esLegible(anterior) || !esLegible(actual)) {
    return { ok: false, razon: 'revision' };
  }

  return calcularCargo(anterior, actual, resolverTarifa(d, accountId));
}

/**
 * Abre un caso (no modifica lecturas ni cargos) y devuelve su caseId.
 * @param {{accountId?: string, subject?: string, canal?: string}} args
 * @param {object} deps
 * @returns {{ok: true, caseId: string, status: string}}
 */
function abrirCaso(args, deps) {
  const d = deps || {};
  const a = args || {};
  const casos = d.casos;

  // Preferimos casos.abrir (firma conocida); si no, un bandeja.abrir inyectado.
  if (casos && typeof casos.abrir === 'function') {
    const caso = casos.abrir({
      accountId: a.accountId,
      subject: a.subject,
      canal: a.canal,
      actor: 'agent'
    });
    return { ok: true, caseId: caso.caseId, status: caso.status };
  }
  if (d.bandeja && typeof d.bandeja.abrir === 'function') {
    const caso = d.bandeja.abrir(a);
    return { ok: true, caseId: caso.caseId, status: caso.status };
  }
  throw crearError('sin_casos', 'abrir_caso: no hay deps.casos.abrir disponible');
}

/**
 * Agrega una nota verificada a un caso existente. Propaga errores del store
 * (p.ej. code 'no_existe' / 'no_verificado').
 * @param {{caseId?: string, nota?: string, canal?: string}} args
 * @param {object} deps
 * @returns {{ok: true, agregado: boolean}}
 */
function agregarNota(args, deps) {
  const d = deps || {};
  const a = args || {};
  const casos = d.casos;
  if (!casos || typeof casos.agregarNota !== 'function') {
    throw crearError('sin_casos', 'agregar_nota: no hay deps.casos.agregarNota disponible');
  }
  const resultado = casos.agregarNota(a.caseId, {
    canal: a.canal,
    actor: 'agent',
    nota: a.nota,
    verificado: true
  });
  return { ok: true, agregado: Boolean(resultado && resultado.agregado) };
}

/**
 * Ejecuta una tool local por nombre. Pura: sin red, sin estado oculto.
 * Lanza en tools de escritura cuando el store rechaza; nunca inventa datos.
 * @param {string} nombre
 * @param {object} args
 * @param {object} deps
 * @returns {object}
 */
function ejecutarTool(nombre, args, deps) {
  const d = deps || {};
  switch (nombre) {
    case 'consultar_lectura':
      return consultarLectura(args, d);
    case 'consultar_cargo':
      return consultarCargo(args, d);
    case 'abrir_caso':
      return abrirCaso(args, d);
    case 'agregar_nota':
      return agregarNota(args, d);
    default:
      // Mismo código que el loop de responder(): tool fuera del contrato,
      // no se ejecuta. (Antes devolvía 'tool_desconocida'; inconsistente
      // con responder() y con la promesa del docstring del módulo.)
      return { error: 'tool_no_permitida', nombre: nombre === undefined ? null : String(nombre) };
  }
}

// ---------------------------------------------------------------------------
// Agente
// ---------------------------------------------------------------------------

/**
 * Crea el agente de Mistral con function-calling.
 *
 * @param {object} deps
 * @param {string} [deps.apiKey]
 * @param {string} [deps.modelo='mistral-small-latest']
 * @param {string} [deps.baseUrl='https://api.mistral.ai/v1']
 * @param {Function} [deps.fetchImpl] fetch inyectable (default global fetch)
 * @param {object} [deps.ingesta] lector de lecturas (listar)
 * @param {object} [deps.casos] store de casos (abrir/agregarNota)
 * @param {object} [deps.bandeja] bandeja opcional (abrir)
 * @param {number} [deps.tarifa] tarifa CLP por m3 (o deps.tarifaDe/deps.tarifas)
 * @returns {object} agente con tools + responder
 */
function crearAgente(deps) {
  const d = deps || {};
  const modelo = d.modelo || 'mistral-small-latest';
  const baseUrl = String(d.baseUrl || 'https://api.mistral.ai/v1').replace(/\/+$/, '');
  const apiKey = d.apiKey;
  const fetchImpl = typeof d.fetchImpl === 'function'
    ? d.fetchImpl
    : (typeof fetch === 'function' ? fetch : null);
  const url = baseUrl + '/chat/completions';

  /** Arma messages a partir del mensaje del usuario + contexto opcional. */
  function armarMensajes(mensaje, contexto) {
    const messages = [{ role: 'system', content: SYSTEM_PROMPT }];

    if (Array.isArray(contexto)) {
      messages.push(...contexto);
    } else if (typeof contexto === 'string') {
      if (contexto.trim()) messages.push({ role: 'system', content: contexto });
    } else if (esObjeto(contexto)) {
      if (Array.isArray(contexto.messages)) messages.push(...contexto.messages);
      if (typeof contexto.sistema === 'string' && contexto.sistema.trim()) {
        messages.push({ role: 'system', content: contexto.sistema });
      }
    }

    messages.push({ role: 'user', content: mensaje === undefined || mensaje === null ? '' : String(mensaje) });
    return messages;
  }

  /** POST {baseUrl}/chat/completions con {model, messages, tools, tool_choice}. */
  async function llamarModelo(messages) {
    if (!fetchImpl) {
      throw crearError('sin_fetch', 'agente: no hay fetch disponible');
    }
    let res;
    try {
      res = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'Authorization': 'Bearer ' + (apiKey === undefined ? '' : apiKey),
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ model: modelo, messages, tools: TOOLS, tool_choice: 'auto' })
      });
    } catch (e) {
      throw crearError('mistral_red', 'mistral_red: ' + (e && e.message ? e.message : String(e)));
    }
    if (!res || res.ok === false) {
      throw crearError('mistral_http', 'mistral_http: HTTP ' + (res ? res.status : 'sin respuesta'));
    }
    if (typeof res.json === 'function') {
      return res.json();
    }
    return res;
  }

  function extraerMensaje(data) {
    if (!data || !Array.isArray(data.choices) || data.choices.length === 0) return null;
    const choice = data.choices[0];
    return choice.message || choice.delta || null;
  }

  /**
   * Responde a un mensaje usando Mistral + tools locales.
   * @param {string} mensaje
   * @param {*} [contexto]
   * @returns {Promise<{texto: string, toolsUsadas: string[], iteraciones: number}>}
   */
  async function responder(mensaje, contexto) {
    const messages = armarMensajes(mensaje, contexto);
    const toolsUsadas = [];
    let texto = '';
    let iteraciones = 0;

    while (iteraciones < MAX_ITERACIONES) {
      iteraciones += 1;
      const data = await llamarModelo(messages);
      const msg = extraerMensaje(data);

      if (!msg) {
        texto = '';
        break;
      }

      const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];

      if (toolCalls.length === 0) {
        // Texto directo: se devuelve sin ejecutar tools.
        texto = msg.content === undefined || msg.content === null ? '' : String(msg.content);
        break;
      }

      // El modelo pidió tools: registrar el mensaje del assistant y ejecutar.
      messages.push({
        role: 'assistant',
        content: msg.content === undefined || msg.content === null ? null : msg.content,
        tool_calls: toolCalls
      });

      for (const tc of toolCalls) {
        const nombre = tc && tc.function ? tc.function.name : undefined;
        const args = parsearArgumentos(tc);
        let resultado;

        if (!NOMBRES_TOOLS.has(nombre)) {
          // Seguridad: tool fuera del contrato → no se ejecuta.
          resultado = { error: 'tool_no_permitida', nombre: nombre === undefined ? null : String(nombre) };
        } else {
          toolsUsadas.push(nombre);
          try {
            resultado = ejecutarTool(nombre, args, d);
          } catch (e) {
            resultado = {
              error: (e && e.code) ? e.code : 'error',
              message: e && e.message ? e.message : String(e)
            };
          }
        }

        messages.push({
          role: 'tool',
          tool_call_id: tc && tc.id !== undefined ? tc.id : undefined,
          name: nombre,
          content: serializar(resultado)
        });
      }
      // Vuelve a llamar al modelo con los resultados de las tools.
    }

    return { texto, toolsUsadas, iteraciones };
  }

  return {
    TOOLS,
    consultar_lectura: (accountId) => ejecutarTool('consultar_lectura', { accountId }, d),
    consultar_cargo: (accountId, periodo) => ejecutarTool('consultar_cargo', { accountId, periodo }, d),
    abrir_caso: (accountId, subject, canal) => ejecutarTool('abrir_caso', { accountId, subject, canal }, d),
    agregar_nota: (caseId, nota, canal) => ejecutarTool('agregar_nota', { caseId, nota, canal }, d),
    responder
  };
}

module.exports = {
  crearAgente,
  TOOLS,
  ejecutarTool,
  // helpers exportados para pruebas directas
  consultarLectura,
  consultarCargo,
  abrirCaso,
  agregarNota,
  NOMBRES_TOOLS,
  MAX_ITERACIONES
};
