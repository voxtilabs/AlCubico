'use strict';


/**
 * WaterX — agente de atención con Mistral (function-calling).
 *
 * Decisión de migración a TypeScript (rama ts-b-bandeja):
 * - Se mantiene `module.exports` y `require` (CommonJS) para no romper a los
 *   otros módulos de `lib/` y a los agentes que migran en paralelo. Node 24
 *   ejecuta `.ts` nativamente (type-stripping): los tipos no agregan runtime.
 * - La firma exportada NO cambia (`crearAgente`, `TOOLS`, `ejecutarTool`,
 *   `consultarLectura`, `consultarCargo`, `abrirCaso`, `agregarNota`,
 *   `NOMBRES_TOOLS`, `MAX_ITERACIONES`).
 * - `require('./cargo.ts')` conserva CommonJS sobre el modulo ya migrado.
 * - Solo `export type` (se borra en runtime); NADA de `enum` (uniones de
 *   strings).
 * - La apiKey NO se hardcodea: se inyecta por `deps.apiKey` (se conserva).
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

const { calcularCargo } = require('./cargo.ts');

/** Catálogo de tools (contrato OpenAPI/Mistral). No se duplica a mano. */
const TOOLS = require('../contracts/mistral-tools.json');

/** Una tool en formato function-calling (subconjunto del contrato Mistral). */
export type Tool = {
  type: 'function';
  function: {
    name: string;
    description?: string;
    parameters?: Record<string, unknown>;
  };
};

/** Mensaje del protocolo Mistral/OpenAI (roles system/user/assistant/tool). */
export type MensajeMistral = {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content?: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
};

/** Llamada a tool que pide el modelo. */
export type ToolCall = {
  id?: string;
  type?: string;
  function?: {
    name?: string;
    arguments?: unknown;
  };
};

/** Argumentos de una tool: objeto plano (o {} si no parseable). */
export type ArgsTool = Record<string, unknown>;

/** Error de dominio con `code`. */
export type ErrorConCodigo = Error & { code?: string };

/** Lectura tal como la expone lib/ingesta.js. */
export type Lectura = {
  accountId?: string;
  captureId?: string;
  takenAt?: string;
  value?: number;
  unit?: string;
  evidence?: { type?: string; legible?: boolean; hash?: string };
};

/** Resultado de `responder` del agente. */
export type ResultadoResponder = {
  texto: string;
  toolsUsadas: string[];
  iteraciones: number;
};

/** Resultado posible de `ejecutarTool` (forma laxa a propósito). */
export type ResultadoTool = Record<string, unknown>;

/** Dependencias inyectables del agente. */
export type DepsAgente = {
  apiKey?: string;
  modelo?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  ingesta?: { listar(accountId?: string): Lectura[] };
  casos?: {
    abrir(payload: { accountId?: string; subject?: string; canal?: string; actor: string }): { caseId: string; status: string };
    agregarNota(caseId: string, nota: { canal?: string; actor: string; nota?: string; verificado: boolean }): { agregado?: boolean };
  };
  bandeja?: { abrir(args: ArgsTool): { caseId: string; status: string } };
  tarifa?: number;
  tarifaDe?: (accountId?: string) => number | undefined;
  tarifas?: Record<string, number | undefined>;
};

/** Agente creado por `crearAgente`. */
export type Agente = {
  TOOLS: Tool[];
  consultar_lectura(accountId?: string): ResultadoTool;
  consultar_cargo(accountId?: string, periodo?: string): ResultadoTool;
  abrir_caso(accountId?: string, subject?: string, canal?: string): ResultadoTool;
  agregar_nota(caseId?: string, nota?: string, canal?: string): ResultadoTool;
  responder(mensaje?: unknown, contexto?: unknown): Promise<ResultadoResponder>;
};

/** Nombres permitidos, derivados del contrato (defensa en profundidad). */
const NOMBRES_TOOLS = new Set(
  (TOOLS as Tool[]).map((t) => (t && t.function ? t.function.name : undefined)).filter(Boolean)
);

/** Máximo de llamadas al modelo por respuesta (1 tool-loop = 1 iteración). */
const MAX_ITERACIONES = 3;

/** Instrucción de sistema: el agente no estima montos, solo reporta tools. */
const SYSTEM_PROMPT =
  'Sos el agente de atención de AlCubico. Respondés en español, breve y claro. ' +
  'Usás las herramientas disponibles para obtener datos reales de la cuenta. ' +
  'NUNCA inventes ni estimes montos, consumos, fechas ni estados: si una ' +
  'herramienta no devuelve el dato, decí que no está disponible o que el cargo ' +
  'queda en revisión. No modifiques montos, lecturas ni cargos.';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function crearError(code: string, message: string): ErrorConCodigo {
  const err = new Error(message) as ErrorConCodigo;
  err.code = code;
  return err;
}

function esObjeto(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Una lectura es legible si su evidencia lo marca explícitamente. */
function esLegible(lectura: unknown): boolean {
  return Boolean(lectura && esObjeto(lectura) && esObjeto(lectura.evidence) && lectura.evidence.legible === true);
}

/** JSON seguro para el mensaje role:'tool' (nunca lanza por ciclos/BigInt). */
function serializar(valor: unknown): string {
  if (valor === undefined) return 'null';
  try {
    return JSON.stringify(valor);
  } catch (_e) {
    return JSON.stringify({ error: 'resultado_no_serializable' });
  }
}

/** Tarifa inyectable por deps; sin default para no inventar montos. */
function resolverTarifa(deps: DepsAgente, accountId?: string): number | undefined {
  if (typeof deps.tarifa === 'number') return deps.tarifa;
  if (typeof deps.tarifaDe === 'function') return deps.tarifaDe(accountId);
  if (esObjeto(deps.tarifas) && deps.tarifas[accountId as string] !== undefined) {
    return deps.tarifas[accountId as string];
  }
  return undefined; // cargo.calcularCargo -> tarifa_invalida (nunca inventa)
}

/**
 * Parsea los argumentos de un tool_call. Acepta string JSON o el objeto ya
 * presente; ante JSON inválido devuelve {} (la tool decide qué falta).
 */
function parsearArgumentos(toolCall: ToolCall | undefined): ArgsTool {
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
 * @returns lectura o { error: 'sin_lecturas' }
 */
function consultarLectura(args: ArgsTool | undefined, deps: DepsAgente | undefined): Lectura | ResultadoTool {
  const accountId = args ? (args.accountId as string | undefined) : undefined;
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
 * @returns resultado de cargo.calcularCargo
 */
function consultarCargo(args: ArgsTool | undefined, deps: DepsAgente | undefined): ResultadoTool {
  const d = deps || {};
  const accountId = args ? (args.accountId as string | undefined) : undefined;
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
 * @returns {{ok: true, caseId: string, status: string}}
 */
function abrirCaso(args: ArgsTool | undefined, deps: DepsAgente | undefined): ResultadoTool {
  const d = deps || {};
  const a = args || {};
  const casos = d.casos;

  // Preferimos casos.abrir (firma conocida); si no, un bandeja.abrir inyectado.
  if (casos && typeof casos.abrir === 'function') {
    const caso = casos.abrir({
      accountId: a.accountId as string | undefined,
      subject: a.subject as string | undefined,
      canal: a.canal as string | undefined,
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
 * @returns {{ok: true, agregado: boolean}}
 */
function agregarNota(args: ArgsTool | undefined, deps: DepsAgente | undefined): ResultadoTool {
  const d = deps || {};
  const a = args || {};
  const casos = d.casos;
  if (!casos || typeof casos.agregarNota !== 'function') {
    throw crearError('sin_casos', 'agregar_nota: no hay deps.casos.agregarNota disponible');
  }
  const resultado = casos.agregarNota(a.caseId as string, {
    canal: a.canal as string | undefined,
    actor: 'agent',
    nota: a.nota as string | undefined,
    verificado: true
  });
  return { ok: true, agregado: Boolean(resultado && resultado.agregado) };
}

/**
 * Ejecuta una tool local por nombre. Pura: sin red, sin estado oculto.
 * Lanza en tools de escritura cuando el store rechaza; nunca inventa datos.
 */
function ejecutarTool(nombre: unknown, args: ArgsTool | undefined, deps: DepsAgente | undefined): ResultadoTool {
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
 * deps.apiKey se inyecta (NUNCA se hardcodea); deps.fetchImpl es inyectable
 * (default global fetch).
 */
function crearAgente(deps?: DepsAgente): Agente {
  const d = deps || {};
  const modelo = d.modelo || 'mistral-small-latest';
  const baseUrl = String(d.baseUrl || 'https://api.mistral.ai/v1').replace(/\/+$/, '');
  const apiKey = d.apiKey;
  const fetchImpl = typeof d.fetchImpl === 'function'
    ? d.fetchImpl
    : (typeof fetch === 'function' ? fetch : null);
  const url = baseUrl + '/chat/completions';

  /** Arma messages a partir del mensaje del usuario + contexto opcional. */
  function armarMensajes(mensaje: unknown, contexto: unknown): MensajeMistral[] {
    const messages: MensajeMistral[] = [{ role: 'system', content: SYSTEM_PROMPT }];

    if (Array.isArray(contexto)) {
      messages.push(...(contexto as MensajeMistral[]));
    } else if (typeof contexto === 'string') {
      if (contexto.trim()) messages.push({ role: 'system', content: contexto });
    } else if (esObjeto(contexto)) {
      if (Array.isArray(contexto.messages)) messages.push(...(contexto.messages as MensajeMistral[]));
      if (typeof contexto.sistema === 'string' && contexto.sistema.trim()) {
        messages.push({ role: 'system', content: contexto.sistema });
      }
    }

    messages.push({ role: 'user', content: mensaje === undefined || mensaje === null ? '' : String(mensaje) });
    return messages;
  }

  /** POST {baseUrl}/chat/completions con {model, messages, tools, tool_choice}. */
  async function llamarModelo(messages: MensajeMistral[]): Promise<unknown> {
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
      throw crearError('mistral_red', 'mistral_red: ' + (e && (e as Error).message ? (e as Error).message : String(e)));
    }
    if (!res || res.ok === false) {
      throw crearError('mistral_http', 'mistral_http: HTTP ' + (res ? res.status : 'sin respuesta'));
    }
    if (typeof res.json === 'function') {
      return res.json();
    }
    return res;
  }

  function extraerMensaje(data: unknown): MensajeMistral | null {
    if (!data || !Array.isArray((data as { choices?: unknown }).choices) || (data as { choices: unknown[] }).choices.length === 0) return null;
    const choice = (data as { choices: { message?: MensajeMistral; delta?: MensajeMistral }[] }).choices[0];
    return choice.message || choice.delta || null;
  }

  /**
   * Responde a un mensaje usando Mistral + tools locales.
   */
  async function responder(mensaje?: unknown, contexto?: unknown): Promise<ResultadoResponder> {
    const messages = armarMensajes(mensaje, contexto);
    const toolsUsadas: string[] = [];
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

      const toolCalls: ToolCall[] = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];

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
        let resultado: ResultadoTool;

        if (!NOMBRES_TOOLS.has(nombre)) {
          // Seguridad: tool fuera del contrato → no se ejecuta.
          resultado = { error: 'tool_no_permitida', nombre: nombre === undefined ? null : String(nombre) };
        } else {
          toolsUsadas.push(nombre as string);
          try {
            resultado = ejecutarTool(nombre, args, d);
          } catch (e) {
            resultado = {
              error: (e && (e as ErrorConCodigo).code) ? (e as ErrorConCodigo).code : 'error',
              message: e && (e as Error).message ? (e as Error).message : String(e)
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
    consultar_lectura: (accountId?: string) => ejecutarTool('consultar_lectura', { accountId }, d),
    consultar_cargo: (accountId?: string, periodo?: string) => ejecutarTool('consultar_cargo', { accountId, periodo }, d),
    abrir_caso: (accountId?: string, subject?: string, canal?: string) => ejecutarTool('abrir_caso', { accountId, subject, canal }, d),
    agregar_nota: (caseId?: string, nota?: string, canal?: string) => ejecutarTool('agregar_nota', { caseId, nota, canal }, d),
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
