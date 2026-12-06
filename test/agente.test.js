'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const { crearAgente, TOOLS, ejecutarTool, NOMBRES_TOOLS, MAX_ITERACIONES } = require('../lib/agente.js');
const CONTRATO = require('../contracts/mistral-tools.json');
const { crearIngesta } = require('../lib/ingesta.js');

// Clave FALSA, sintética como el resto de los fixtures: jamás un secreto real.
const API_KEY = 'FAKE-clave-mistral-solo-para-tests';
const URL_CHAT = 'https://api.mistral.ai/v1/chat/completions';
const NOMBRES_EN_ORDEN = ['consultar_lectura', 'consultar_cargo', 'abrir_caso', 'agregar_nota'];

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

/** Respuesta Mistral (OpenAI-compatible) con texto directo y sin tool_calls. */
function respTexto(texto) {
  return {
    respuesta: {
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ index: 0, message: { role: 'assistant', content: texto } }]
      })
    }
  };
}

/** Respuesta Mistral con un tool_call de function-calling. */
function respToolCall(nombre, args, id) {
  return {
    respuesta: {
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{
          index: 0,
          message: {
            role: 'assistant',
            content: null,
            tool_calls: [{
              id: id || 'call_1',
              type: 'function',
              function: { name: nombre, arguments: JSON.stringify(args) }
            }]
          }
        }]
      })
    }
  };
}

/** Respuesta HTTP de error (ok:false), p.ej. 500. */
function respHttpError(status) {
  return { respuesta: { ok: false, status, json: async () => ({}) } };
}

/**
 * fetch falso: inspecciona el body de cada POST (messages, tools, tool_choice)
 * y devuelve las respuestas guionadas en orden. Si se agotan, lanza (detecta
 * loops descontrolados). Un spec con `redError` simula fallo de red.
 */
function crearFetchFake(respuestas) {
  const llamadas = [];
  const fetchImpl = async (url, init) => {
    llamadas.push({ url, init, body: JSON.parse(init.body) });
    const spec = respuestas[llamadas.length - 1];
    if (spec === undefined) {
      throw new Error('fetchFake: se agotaron las respuestas guionadas (llamada ' + llamadas.length + ')');
    }
    if (spec.redError) throw spec.redError;
    return spec.respuesta;
  };
  return { fetchImpl, llamadas };
}

/** Ingesta falsa con registro de llamadas (prueba que la tool se ejecutó). */
function crearIngestaFake(porCuenta) {
  const listarLlamadas = [];
  return {
    listarLlamadas,
    listar(accountId) {
      listarLlamadas.push(accountId);
      const lecturas = porCuenta[accountId];
      return Array.isArray(lecturas) ? lecturas.slice() : [];
    }
  };
}

/** Casos falsos con registro de llamadas (delegación de abrir_caso/agregar_nota). */
function crearCasosFake() {
  const llamadas = { abrir: [], agregarNota: [] };
  return {
    llamadas,
    abrir(payload) {
      llamadas.abrir.push(payload);
      return { caseId: 'C-202612-000001', status: 'open' };
    },
    agregarNota(caseId, nota) {
      llamadas.agregarNota.push({ caseId, nota });
      return { agregado: true };
    }
  };
}

/** Ingesta REAL (lib/ingesta.js) con lecturas registradas de una vez. */
function ingestaReal(...lecturas) {
  const ingesta = crearIngesta();
  for (const l of lecturas) ingesta.registrar(l);
  return ingesta;
}

function lectura(accountId, captureId, takenAt, value, legible) {
  return {
    accountId,
    captureId,
    takenAt,
    value,
    unit: 'm3',
    evidence: { type: 'photo', legible, hash: 'hash-' + captureId }
  };
}

const LECTURA_150 = {
  readingId: 'R-202612-000001',
  accountId: 'WX-000001',
  takenAt: '2026-12-05T10:00:00.000Z',
  value: 150,
  unit: 'm3',
  evidence: { type: 'photo', legible: true, hash: 'hash-foto' }
};

// ---------------------------------------------------------------------------
// 1. Contrato de tools
// ---------------------------------------------------------------------------

test('agente: TOOLS tiene 4 herramientas y coincide con contracts/mistral-tools.json (mismo orden/ids)', () => {
  assert.equal(TOOLS.length, 4);
  assert.deepEqual(TOOLS, CONTRATO);
  assert.deepEqual(TOOLS.map((t) => t.function.name), NOMBRES_EN_ORDEN);
  // El agente instanciado expone el MISMO contrato.
  const agente = crearAgente({ apiKey: API_KEY, fetchImpl: crearFetchFake([respTexto('x')]).fetchImpl });
  assert.deepEqual(agente.TOOLS, CONTRATO);
  // Nombres permitidos derivados del contrato (defensa en profundidad).
  assert.equal(NOMBRES_TOOLS.size, 4);
  for (const nombre of NOMBRES_EN_ORDEN) assert.ok(NOMBRES_TOOLS.has(nombre), 'falta ' + nombre);
});

// ---------------------------------------------------------------------------
// 2. Respuesta de texto directo
// ---------------------------------------------------------------------------

test('agente: respuesta de texto directo devuelve {texto, toolsUsadas:[], iteraciones:1} y no llama tools', async () => {
  const ingesta = crearIngestaFake({ 'WX-000001': [] });
  const { fetchImpl, llamadas } = crearFetchFake([respTexto('¡Hola! Soy el agente de WaterX.')]);
  const agente = crearAgente({ apiKey: API_KEY, fetchImpl, ingesta });

  const res = await agente.responder('hola');

  assert.deepEqual(res, { texto: '¡Hola! Soy el agente de WaterX.', toolsUsadas: [], iteraciones: 1 });
  assert.equal(llamadas.length, 1);
  assert.equal(ingesta.listarLlamadas.length, 0, 'no debe consultar la ingesta');
});

// ---------------------------------------------------------------------------
// 3. Shape del request + apiKey solo en el header
// ---------------------------------------------------------------------------

test('agente: el request lleva Authorization Bearer, model correcto, tool_choice auto y las tools del contrato', async () => {
  const ingesta = crearIngestaFake({});
  const def = crearFetchFake([respTexto('ok')]);
  await crearAgente({ apiKey: API_KEY, fetchImpl: def.fetchImpl, ingesta }).responder('hola');

  assert.equal(def.llamadas.length, 1);
  const req = def.llamadas[0];
  assert.equal(req.url, URL_CHAT);
  assert.equal(req.init.method, 'POST');
  assert.equal(req.init.headers['Authorization'], 'Bearer ' + API_KEY);
  assert.equal(req.init.headers['Content-Type'], 'application/json');
  assert.equal(req.body.model, 'mistral-small-latest', 'modelo por defecto');
  assert.equal(req.body.tool_choice, 'auto');
  assert.deepEqual(req.body.tools, CONTRATO, 'las tools del request son las del contrato');
  assert.equal(req.body.messages[0].role, 'system');
  assert.deepEqual(req.body.messages[req.body.messages.length - 1], { role: 'user', content: 'hola' });

  // Modelo inyectado (no hardcodeado) y baseUrl con slash final normalizada.
  const custom = crearFetchFake([respTexto('ok')]);
  await crearAgente({
    apiKey: API_KEY,
    modelo: 'mistral-micro-test',
    baseUrl: 'https://fake-mistral.test/v1/',
    fetchImpl: custom.fetchImpl,
    ingesta
  }).responder('hola');
  assert.equal(custom.llamadas[0].url, 'https://fake-mistral.test/v1/chat/completions');
  assert.equal(custom.llamadas[0].body.model, 'mistral-micro-test');
});

test('agente: la apiKey viaja SOLO en el header (nunca en url, body ni resultado)', async () => {
  const ingesta = crearIngestaFake({ 'WX-000001': [LECTURA_150] });
  const { fetchImpl, llamadas } = crearFetchFake([
    respToolCall('consultar_lectura', { accountId: 'WX-000001' }, 'call_1'),
    respTexto('Tu última lectura es 150 m3.')
  ]);
  const res = await crearAgente({ apiKey: API_KEY, fetchImpl, ingesta }).responder('mi lectura');

  for (const req of llamadas) {
    assert.ok(!req.url.includes(API_KEY), 'la apiKey no va en la URL');
    assert.ok(!JSON.stringify(req.body).includes(API_KEY), 'la apiKey no va en el body');
  }
  assert.ok(!JSON.stringify(res).includes(API_KEY), 'la apiKey no va en el resultado');
});

// ---------------------------------------------------------------------------
// 4. Loop de tool_calls
// ---------------------------------------------------------------------------

test('agente: tool_call consultar_lectura se ejecuta, el resultado vuelve al modelo y toolsUsadas lo registra', async () => {
  const ingesta = crearIngestaFake({ 'WX-000001': [LECTURA_150] });
  const { fetchImpl, llamadas } = crearFetchFake([
    respToolCall('consultar_lectura', { accountId: 'WX-000001' }, 'call_1'),
    respTexto('Tu última lectura es 150 m3.')
  ]);
  const agente = crearAgente({ apiKey: API_KEY, fetchImpl, ingesta });

  const res = await agente.responder('¿cuál es mi última lectura?');

  assert.deepEqual(res, {
    texto: 'Tu última lectura es 150 m3.',
    toolsUsadas: ['consultar_lectura'],
    iteraciones: 2
  });
  // La tool SE ejecutó con el accountId que pidió el modelo.
  assert.deepEqual(ingesta.listarLlamadas, ['WX-000001']);
  // El segundo turno recibió assistant(tool_calls) + tool(resultado serializado).
  const msgs = llamadas[1].body.messages;
  assert.equal(msgs.length, 4);
  assert.equal(msgs[2].role, 'assistant');
  assert.equal(msgs[2].tool_calls[0].function.name, 'consultar_lectura');
  assert.equal(msgs[3].role, 'tool');
  assert.equal(msgs[3].tool_call_id, 'call_1');
  assert.equal(msgs[3].name, 'consultar_lectura');
  assert.deepEqual(JSON.parse(msgs[3].content), LECTURA_150);
});

test('agente: tool fuera del contrato NO se ejecuta en el loop (devuelve tool_no_permitida al modelo)', async () => {
  const ingesta = crearIngestaFake({ 'WX-000001': [LECTURA_150] });
  const casos = crearCasosFake();
  const { fetchImpl, llamadas } = crearFetchFake([
    respToolCall('tool_inventada', { accountId: 'WX-000001' }, 'call_x'),
    respTexto('No tengo disponible esa consulta.')
  ]);
  const agente = crearAgente({ apiKey: API_KEY, fetchImpl, ingesta, casos });

  const res = await agente.responder('consultame cualquier cosa');

  assert.equal(res.toolsUsadas.length, 0, 'la tool inventada no cuenta como usada');
  assert.equal(res.iteraciones, 2);
  assert.equal(res.texto, 'No tengo disponible esa consulta.');
  assert.equal(ingesta.listarLlamadas.length, 0, 'no se ejecutó nada contra la ingesta');
  assert.equal(casos.llamadas.abrir.length, 0, 'no se abrió ningún caso');
  const msgTool = llamadas[1].body.messages.find((m) => m.role === 'tool');
  assert.deepEqual(JSON.parse(msgTool.content), { error: 'tool_no_permitida', nombre: 'tool_inventada' });
});

// ---------------------------------------------------------------------------
// 5. ejecutarTool directo (sin red)
// ---------------------------------------------------------------------------

test('ejecutarTool: consultar_cargo con dos lecturas legibles y tarifa devuelve consumo y monto', () => {
  const ingesta = ingestaReal(
    lectura('WX-000001', 'cap-1', '2026-11-05T10:00:00.000Z', 120, true),
    lectura('WX-000001', 'cap-2', '2026-12-05T10:00:00.000Z', 150, true)
  );
  const res = ejecutarTool('consultar_cargo', { accountId: 'WX-000001', periodo: '2026-12' }, { ingesta, tarifa: 200 });

  assert.equal(res.ok, true);
  assert.equal(res.consumoM3, 30);
  assert.equal(res.monto, 6000);
  assert.ok(Number.isInteger(res.monto), 'monto en CLP enteros');
  assert.equal(res.periodo, '2026-12');
  assert.match(res.cargoId, /^CARGO-202612-\d{6}$/);
});

test('ejecutarTool: consultar_cargo con una lectura ilegible queda en revisión y NO inventa monto', () => {
  const ingesta = ingestaReal(
    lectura('WX-000002', 'cap-1', '2026-11-05T10:00:00.000Z', 100, true),
    lectura('WX-000002', 'cap-2', '2026-12-05T10:00:00.000Z', 140, false) // ilegible
  );
  const res = ejecutarTool('consultar_cargo', { accountId: 'WX-000002', periodo: '2026-12' }, { ingesta, tarifa: 200 });

  assert.deepEqual(res, { ok: false, razon: 'revision' });
  assert.ok(!('monto' in res) && !('consumoM3' in res), 'sin monto ni consumo inventado');

  // Con una sola lectura tampoco hay cargo: mismo 'revision', sin monto.
  const una = ingestaReal(lectura('WX-000003', 'cap-1', '2026-11-05T10:00:00.000Z', 100, true));
  assert.deepEqual(
    ejecutarTool('consultar_cargo', { accountId: 'WX-000003' }, { ingesta: una, tarifa: 200 }),
    { ok: false, razon: 'revision' }
  );
});

test('ejecutarTool: consultar_cargo sin tarifa no inventa monto (tarifa_invalida)', () => {
  const ingesta = ingestaReal(
    lectura('WX-000001', 'cap-1', '2026-11-05T10:00:00.000Z', 120, true),
    lectura('WX-000001', 'cap-2', '2026-12-05T10:00:00.000Z', 150, true)
  );
  const res = ejecutarTool('consultar_cargo', { accountId: 'WX-000001' }, { ingesta });

  assert.deepEqual(res, { ok: false, razon: 'tarifa_invalida' });
  assert.ok(!('monto' in res), 'sin tarifa no hay monto');
});

test('ejecutarTool: tool inventada devuelve {error:"tool_no_permitida"} sin ejecutar nada', () => {
  const ingesta = crearIngestaFake({ 'WX-000001': [LECTURA_150] });
  const casos = crearCasosFake();
  const deps = { ingesta, casos, tarifa: 200 };

  const res = ejecutarTool('tool_inventada', { accountId: 'WX-000001' }, deps);

  assert.equal(res.error, 'tool_no_permitida');
  assert.equal(res.nombre, 'tool_inventada');
  assert.equal(ingesta.listarLlamadas.length, 0, 'no se ejecutó ninguna consulta');
  assert.equal(casos.llamadas.abrir.length, 0, 'no se abrió ningún caso');
  assert.equal(casos.llamadas.agregarNota.length, 0, 'no se agregó ninguna nota');
});

// ---------------------------------------------------------------------------
// 6. Cota del loop
// ---------------------------------------------------------------------------

test('agente: si el modelo pide tools para siempre, no pasa de 3 iteraciones (sin loop infinito)', { timeout: 5000 }, async () => {
  assert.equal(MAX_ITERACIONES, 3);
  const ingesta = crearIngestaFake({ 'WX-000001': [LECTURA_150] });
  // 10 respuestas con tool_call: de sobra para detectar un loop descontrolado
  // (el fake lanza si se agotan y el timeout corta un hang real).
  const siempreTools = Array.from({ length: 10 }, () =>
    respToolCall('consultar_lectura', { accountId: 'WX-000001' }, 'call_loop')
  );
  const { fetchImpl, llamadas } = crearFetchFake(siempreTools);
  const agente = crearAgente({ apiKey: API_KEY, fetchImpl, ingesta });

  const res = await agente.responder('consultame todo');

  assert.ok(res && typeof res.texto === 'string', 'devuelve un resultado controlado');
  assert.equal(res.iteraciones, 3, 'nunca pasa de MAX_ITERACIONES');
  assert.equal(llamadas.length, 3, 'como máximo 3 llamadas al modelo');
  assert.equal(res.toolsUsadas.length, 3);
});

// ---------------------------------------------------------------------------
// 7. Errores de red / HTTP
// ---------------------------------------------------------------------------

test('agente: error de red -> error controlado con .code (mistral_red) y sin filtrar la apiKey', async () => {
  const ingesta = crearIngestaFake({});
  const { fetchImpl } = crearFetchFake([{ redError: new Error('connect ECONNREFUSED 1.2.3.4:443') }]);
  const agente = crearAgente({ apiKey: API_KEY, fetchImpl, ingesta });

  await assert.rejects(
    () => agente.responder('hola'),
    (e) => e.code === 'mistral_red' && !e.message.includes(API_KEY)
  );
});

test('agente: HTTP 500 -> error controlado con .code (mistral_http) y sin filtrar la apiKey', async () => {
  const ingesta = crearIngestaFake({});
  const { fetchImpl } = crearFetchFake([respHttpError(500)]);
  const agente = crearAgente({ apiKey: API_KEY, fetchImpl, ingesta });

  await assert.rejects(
    () => agente.responder('hola'),
    (e) => e.code === 'mistral_http' && e.message.includes('500') && !e.message.includes(API_KEY)
  );
});

// ---------------------------------------------------------------------------
// 8. Delegación en casos / bandeja
// ---------------------------------------------------------------------------

test('ejecutarTool: abrir_caso delega en deps.casos.abrir con los argumentos correctos', () => {
  const casos = crearCasosFake();
  const res = ejecutarTool(
    'abrir_caso',
    { accountId: 'WX-000001', subject: 'Cargo muy alto', canal: 'whatsapp' },
    { casos }
  );

  assert.deepEqual(res, { ok: true, caseId: 'C-202612-000001', status: 'open' });
  assert.deepEqual(casos.llamadas.abrir, [
    { accountId: 'WX-000001', subject: 'Cargo muy alto', canal: 'whatsapp', actor: 'agent' }
  ]);
});

test('ejecutarTool: agregar_nota delega en deps.casos.agregarNota como agent verificado', () => {
  const casos = crearCasosFake();
  const res = ejecutarTool(
    'agregar_nota',
    { caseId: 'C-202612-000001', nota: 'Cliente confirma fuga en el baño', canal: 'sip' },
    { casos }
  );

  assert.deepEqual(res, { ok: true, agregado: true });
  assert.deepEqual(casos.llamadas.agregarNota, [
    {
      caseId: 'C-202612-000001',
      nota: { canal: 'sip', actor: 'agent', nota: 'Cliente confirma fuga en el baño', verificado: true }
    }
  ]);
});

test('ejecutarTool: abrir_caso cae a deps.bandeja.abrir cuando no hay deps.casos', () => {
  const recibidos = [];
  const bandeja = {
    abrir: (args) => {
      recibidos.push(args);
      return { caseId: 'C-BANDEJA-1', status: 'open' };
    }
  };
  const res = ejecutarTool(
    'abrir_caso',
    { accountId: 'WX-000001', subject: 'Lectura ilegible', canal: 'sip' },
    { bandeja }
  );

  assert.deepEqual(res, { ok: true, caseId: 'C-BANDEJA-1', status: 'open' });
  assert.deepEqual(recibidos, [{ accountId: 'WX-000001', subject: 'Lectura ilegible', canal: 'sip' }]);
});

test('ejecutarTool: sin deps de casos/bandeja lanza error controlado sin_casos (no inventa el caso)', () => {
  assert.throws(
    () => ejecutarTool('abrir_caso', { accountId: 'WX-000001', subject: 'x', canal: 'whatsapp' }, {}),
    (e) => e.code === 'sin_casos'
  );
  assert.throws(
    () => ejecutarTool('agregar_nota', { caseId: 'C-1', nota: 'x', canal: 'whatsapp' }, {}),
    (e) => e.code === 'sin_casos'
  );
});
