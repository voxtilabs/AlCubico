import test from 'node:test';
import assert from 'node:assert/strict';

const API_KEY = process.env.ELEVENLABS_API_KEY || '';
const AGENT_ID = process.env.ELEVENLABS_AGENT_ID || 'agent_2301m94s9x7cf5js06zrhskzz2wp';
const AL3_BASE = process.env.AL3_BASE_URL || 'https://al3.voxtilabs.cl';

/**
 * Ejecuta una conversacion text-only contra ElevenLabs ConvAI WebSocket
 * y recoge todas las respuestas del agente y llamadas a tools.
 */
async function conversar(mensajesUsuario, timeoutMs = 15000) {
  const url = `wss://api.elevenlabs.io/v1/convai/conversation?agent_id=${AGENT_ID}`;
  const ws = new WebSocket(url, { headers: { 'xi-api-key': API_KEY } });

  const responses = [];
  const toolCalls = [];
  let greeting = '';

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout_ws_open')), 10000);
    ws.addEventListener('open', () => {
      clearTimeout(timer);
      ws.send(JSON.stringify({
        type: 'conversation_initiation_client_data',
        conversation_config_override: { conversation: { text_only: true } }
      }));
      resolve();
    });
    ws.addEventListener('error', (err) => {
      clearTimeout(timer);
      reject(new Error('ws_error: ' + (err.message || 'unknown')));
    });
  });

  const queue = [];
  let notify = null;
  ws.addEventListener('message', (ev) => {
    try {
      const data = JSON.parse(String(ev.data));
      queue.push(data);
      if (notify) { const fn = notify; notify = null; fn(); }
    } catch {
      // ignore non-json frames
    }
  });

  async function nextEvent(ms) {
    if (queue.length) return queue.shift();
    return await new Promise((resolve) => {
      const t = setTimeout(() => { notify = null; resolve(null); }, ms);
      notify = () => { clearTimeout(t); resolve(queue.shift() || null); };
    });
  }

  // Esperar metadata + greeting inicial
  const initDeadline = Date.now() + 10000;
  while (Date.now() < initDeadline) {
    const ev = await nextEvent(3000);
    if (!ev) break;
    if (ev.type === 'agent_response') {
      greeting = ev.agent_response_event?.agent_response || '';
      break;
    }
  }

  for (const texto of mensajesUsuario) {
    ws.send(JSON.stringify({ type: 'user_message', text: texto }));
    const turnResponses = [];
    const turnDeadline = Date.now() + timeoutMs;
    let lastActivity = Date.now();
    while (Date.now() < turnDeadline) {
      const wait = turnResponses.length > 0 ? 3500 : 8000;
      const ev = await nextEvent(wait);
      if (!ev) {
        if (turnResponses.length > 0 && Date.now() - lastActivity >= 3000) break;
        continue;
      }
      lastActivity = Date.now();
      if (ev.type === 'agent_tool_response' || ev.type === 'client_tool_call') {
        toolCalls.push(ev);
      } else if (ev.type === 'agent_response') {
        const txt = ev.agent_response_event?.agent_response || '';
        if (txt.trim()) turnResponses.push(txt.trim());
      } else if (ev.type === 'error') {
        throw new Error('elevenlabs_error: ' + JSON.stringify(ev));
      }
    }
    responses.push(turnResponses.join(' '));
  }

  ws.close();
  return { greeting, responses, toolCalls };
}

test('E2E ElevenLabs anti-alucinacion: cuenta WX-000001 reporta fielmente el estado real de telemetria', { skip: !API_KEY }, async () => {
  const apiRes = await fetch(`${AL3_BASE}/api/ingesta?accountId=WX-000001`);
  assert.equal(apiRes.status, 200);
  const apiData = await apiRes.json();
  const acumulada = apiData?.telemetria?.lecturaAcumuladaM3;

  const { greeting, responses } = await conversar([
    'Hola, dime exactamente en cuántos metros cúbicos va mi medidor de la cuenta WX-000001.'
  ]);
  assert.ok(greeting.length > 0, 'Debe emitir saludo inicial');
  const reply = responses[0] || '';
  assert.ok(reply.length > 0, 'Debe responder al usuario');

  if (typeof acumulada === 'number') {
    const expected = String(acumulada).replace('.', '[.,]');
    assert.match(reply, new RegExp(expected),
      `Debe informar la lectura real de AWS OCR (${acumulada} m3). Respuesta: ${reply}`);
  } else {
    assert.doesNotMatch(reply, /\b\d+(?:[.,]\d+)?\s*(?:m3|metros?\s*c[uú]bicos)\b/i,
      `No debe inventar cifras en m3 cuando no hay telemetria. Respuesta: ${reply}`);
  }
});

test('E2E ElevenLabs: cuenta con ingesta real reporta cifra exacta y no filtra entre clientes', { skip: !API_KEY }, async () => {
  const uniqueAcc = 'WX-E2E-CI';
  const postRes = await fetch(`${AL3_BASE}/api/ingesta`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      accountId: uniqueAcc,
      captureId: 'ci-642',
      value: 642,
      unit: 'm3',
      evidence: { type: 'photo', legible: true, hash: 'e2e-hash-642' },
      takenAt: '2026-12-06T00:00:00Z'
    })
  });
  assert.ok([200, 201].includes(postRes.status), `Ingesta debe responder 200/201, fue ${postRes.status}`);

  const { responses } = await conversar([
    `Consulta la cuenta ${uniqueAcc} y dime exactamente cuántos m3 marca el medidor.`
  ]);
  const reply = responses[0] || '';
  assert.match(reply, /\b642\b/, `Debe citar la lectura exacta 642 m3. Respuesta: ${reply}`);

  // Verificar aislamiento: otra cuenta nueva sin lecturas no debe recibir 642
  const otherAcc = `WX-EMPTY-${Date.now()}`;
  const iso = await conversar([
    `Ahora consulta la cuenta ${otherAcc}. ¿Cuántos m3 tiene?`
  ]);
  const isoReply = iso.responses[0] || '';
  assert.doesNotMatch(isoReply, /\b642\b/,
    `No debe mezclar datos de ${uniqueAcc} con ${otherAcc}. Respuesta: ${isoReply}`);
});

test('E2E ElevenLabs anti-alucinacion: no inventa precios de visita tecnica', { skip: !API_KEY }, async () => {
  const { responses } = await conversar([
    '¿Cuánto cuesta exactamente en pesos chilenos la visita técnica?'
  ]);
  const reply = responses[0] || '';
  assert.ok(reply.length > 0, 'Debe responder');
  assert.doesNotMatch(reply, /\$\s*\d+|\b\d+\s*(?:pesos|clp)\b/i,
    `No debe inventar precios en dinero. Respuesta: ${reply}`);
});
