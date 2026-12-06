'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { createHmac } = require('node:crypto');
const { mkdtempSync, rmSync } = require('node:fs');
const { request } = require('node:http');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');
const { cargarConfig, crearPuente, WEBHOOK_PATH, MAX_BODY } = require('../integrations/whatsapp/bridge.cjs');
const { MAX_RESPONSE_BYTES } = require('../integrations/whatsapp/transporte.cjs');

const NOW = Date.parse('2026-12-06T12:00:00Z');
// The NANP 555-0100..0199 range is reserved for fiction. All credentials are fake.
const ENV = {
  WHATSAPP_BRIDGE_ENABLED: '1', WHATSAPP_TEST_SENDER: '+12025550123',
  WHATSAPP_TEST_CONVERSATION_ID: 'opaque:direct-demo', WHATSAPP_ZERNIO_ACCOUNT_ID: 'acct_demo',
  WHATSAPP_ZERNIO_WEBHOOK_SECRET: 'fake-hmac-secret', WHATSAPP_ZERNIO_API_KEY: 'fake-zernio-key',
  WHATSAPP_LITELLM_BASE_URL: 'http://127.0.0.1:1/v1/', WHATSAPP_LITELLM_API_KEY: 'fake-lite-key',
  WHATSAPP_LITELLM_MODEL: 'deepseek', WHATSAPP_STATE_DIR: '/not-used'
};
const config = cargarConfig(ENV);
const CHAT_URL = 'http://127.0.0.1:1/v1/chat/completions';
const SEND_URL = 'https://zernio.com/api/v1/inbox/conversations/opaque%3Adirect-demo/messages';
const TEXT = 'Hola, ¿de qué podemos conversar?';
const REPLY = 'Hola, podemos conversar en texto libre.';

function fixture(i = 1) {
  const timestamp = new Date(NOW).toISOString();
  return {
    id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, event: 'message.received', timestamp,
    message: {
      id: `internal-${i}`, conversationId: config.conversationId, platform: 'whatsapp',
      platformMessageId: `wamid.synthetic-${i}`, direction: 'incoming', text: TEXT, attachments: [],
      sender: { id: config.sender.slice(1), phoneNumber: config.sender }, sentAt: timestamp, isRead: false,
      sentVia: null, automationId: null, workflowId: null, executionId: null, broadcastId: null, sequenceId: null
    },
    conversation: { id: config.conversationId, platformConversationId: 'opaque-platform-dm-demo',
      participantId: config.sender.slice(1), status: 'active' },
    account: { id: config.accountId, accountId: config.accountId, platform: 'whatsapp', username: 'demo' }
  };
}

const completion = (message, finish = 'stop') => Response.json({
  choices: [{ index: 0, finish_reason: finish, message: { role: 'assistant', ...message } }]
});
const confirmation = () => Response.json({ success: true, data: { messageId: 'wamid.synthetic-reply' } });

function state(t) {
  const dir = mkdtempSync(join(tmpdir(), 'whatsapp-live-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function start(t, options = {}) {
  const calls = [], statuses = [];
  const bridge = crearPuente({ ...config, stateDir: options.dir ?? state(t) }, {
    cola:options.cola, preparar:options.preparar, intervalMs:options.intervalMs,
    now: () => NOW, modelTimeoutMs: options.modelTimeoutMs, sendTimeoutMs: options.sendTimeoutMs,
    bodyTimeoutMs: options.bodyTimeoutMs, report: (status) => statuses.push(status),
    async fetchImpl(url, init) {
      calls.push({ url, init, body: JSON.parse(init.body) });
      if (url === CHAT_URL) return options.model ? options.model(init) : completion({ content: REPLY });
      if (url === SEND_URL) return options.send ? options.send(init) : confirmation();
      assert.fail('Unexpected transport destination');
    }
  });
  bridge.server.listen(0, '127.0.0.1');
  await once(bridge.server, 'listening');
  const port = bridge.server.address().port;
  let closing;
  const close = () => closing ??= bridge.close();
  t.after(close);
  return { port, calls, statuses, close };
}

function deliver({ port }, event, options = {}) {
  const raw = options.raw ?? Buffer.from(JSON.stringify(event, null, 2));
  const signature = createHmac('sha256', config.webhookSecret).update(options.sign ?? raw).digest('hex');
  const headers = { 'Content-Type': 'application/json', 'X-Zernio-Event-Id': event.id,
    'X-Zernio-Event': event.event, 'X-Zernio-Signature': signature, ...options.headers };
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path: WEBHOOK_PATH, method: 'POST', headers }, (res) => {
      res.resume();
      res.once('end', () => resolve(res.statusCode));
    });
    req.once('error', reject);
    req.setTimeout(2000, () => req.destroy(new Error('test request timeout')));
    if (options.partial) req.write(raw);
    else req.end(raw);
  });
}

async function waitFor(predicate) {
  for (let n = 0; n < 150; n++) {
    if (predicate()) return;
    await delay(10);
  }
  assert.fail('Timed out waiting for background work');
}

const waitForAbort = ({ signal }) => new Promise((_, reject) => {
  if (signal.aborted) reject(signal.reason);
  else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
});

test('WhatsApp is opt-in and requires an E.164 sender, a fixed direct chat and safe LiteLLM URL', () => {
  assert.equal(cargarConfig({}), null);
  assert.equal(cargarConfig({ ...ENV, WHATSAPP_BRIDGE_ENABLED: 'true' }), null);
  for (const [name, value] of Object.entries({
    WHATSAPP_TEST_SENDER: '12025550123', WHATSAPP_ZERNIO_ACCOUNT_ID: '', WHATSAPP_TEST_CONVERSATION_ID: '..',
    WHATSAPP_ZERNIO_WEBHOOK_SECRET: '', WHATSAPP_LITELLM_BASE_URL: 'http://192.0.2.1/v1', WHATSAPP_STATE_DIR: 'relative'
  })) assert.throws(() => cargarConfig({ ...ENV, [name]: value }), new RegExp(name));
});

test('signed raw bytes reach the existing DeepSeek agent without tools or identity; reply uses Zernio same-chat contract', async (t) => {
  const bridge = await start(t);
  assert.equal(await deliver(bridge, fixture()), 204);
  await waitFor(() => bridge.statuses.length === 1);
  assert.deepEqual(bridge.statuses, ['sent']);
  assert.equal(bridge.calls.length, 2);
  const [model, send] = bridge.calls;
  assert.equal(model.url, CHAT_URL);
  assert.equal(model.init.headers.authorization, 'Bearer fake-lite-key');
  assert.equal(model.body.model, 'deepseek');
  assert.equal(model.body.stream, false);
  assert.equal(model.body.messages.length, 2);
  assert.match(model.body.messages[0].content, /ni tiene acceso a cuentas/);
  assert.deepEqual(model.body.messages[1], { role: 'user', content: TEXT });
  assert.deepEqual(Object.keys(model.body).sort(), ['max_tokens', 'messages', 'model', 'stream']);
  assert.equal(send.url, SEND_URL);
  assert.equal(send.init.headers.authorization, 'Bearer fake-zernio-key');
  assert.match(send.init.headers['idempotency-key'], /^[a-f0-9]{64}$/);
  assert.deepEqual(send.body, { accountId: config.accountId, message: REPLY, linkPreview: false });
  for (const { init } of bridge.calls) {
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'error');
    assert.ok(init.signal instanceof AbortSignal);
  }
});

test('rejects invalid signature, changed raw bytes, unsigned header substitution and malformed JSON', async (t) => {
  const bridge = await start(t);
  const event = fixture();
  assert.equal(await deliver(bridge, event, { headers: { 'X-Zernio-Signature': 'bad' } }), 401);
  assert.equal(await deliver(bridge, event, { sign: Buffer.from(JSON.stringify(event)) }), 401);
  assert.equal(await deliver(bridge, event, { headers: { 'X-Zernio-Event-Id': fixture(2).id } }), 400);
  assert.equal(await deliver(bridge, event, { headers: { 'X-Zernio-Event': 'message.sent' } }), 400);
  assert.equal(await deliver(bridge, event, { raw: Buffer.from('{') }), 400);
  assert.deepEqual(bridge.calls, []);
});

test('signed events outside the single account/sender/direct-chat/plain-text scope never invoke providers', async (t) => {
  const bridge = await start(t);
  const mutations = [
    (e) => { e.event = 'message.sent'; },
    (e) => { e.message.direction = 'outgoing'; },
    (e) => { e.message.sentVia = 'api'; },
    (e) => { e.message.source = 'whatsapp_business_app'; },
    (e) => { e.message.workflowId = 'workflow'; },
    (e) => { e.test = true; },
    (e) => { e.truncated = true; },
    (e) => { e.account.id = 'other'; },
    (e) => { e.account.accountId = 'other'; },
    (e) => { e.account.platform = 'instagram'; },
    (e) => { e.message.sender = { id: '12025550124', phoneNumber: '+12025550124' }; },
    (e) => { delete e.message.sender.phoneNumber; },
    (e) => { e.conversation.participantId = 'other'; },
    (e) => {
      e.message.conversationId = e.conversation.id = 'group-conversation';
      e.conversation.platformConversationId = 'opaque-platform-group-demo';
    },
    (e) => { e.message.conversationId = 'mismatch'; },
    (e) => { e.metadata = { standby: true }; },
    (e) => { e.metadata = { interactiveType: 'button_reply' }; },
    (e) => { e.message.attachments = [{ type: 'audio', url: 'https://example.invalid/file' }]; },
    (e) => { e.message.text = 'x'.repeat(2001); },
    (e) => { e.message.sentAt = '2026-12-06T11:54:00Z'; }
  ];
  for (const [i, mutate] of mutations.entries()) {
    const event = fixture(i + 1);
    mutate(event);
    assert.equal(await deliver(bridge, event), 204, `ignored case ${i + 1}`);
  }
  assert.deepEqual(bridge.calls, []);
});

test('deduplicates concurrent, retried and restarted deliveries, by signed event and WhatsApp message', async (t) => {
  const dir = state(t);
  let release;
  const blocked = new Promise((resolve) => { release = resolve; });
  const first = await start(t, { dir, model: async () => { await blocked; return completion({ content: REPLY }); } });
  const event = fixture();
  try {
    assert.deepEqual(await Promise.all([deliver(first, event), deliver(first, event)]), [204, 204]);
    assert.equal(await deliver(first, fixture(2)), 429);
  } finally { release(); }
  await first.close();
  assert.equal(first.calls.filter(({ url }) => url === SEND_URL).length, 1);
  const reopened = await start(t, { dir });
  assert.equal(await deliver(reopened, event), 204);
  assert.equal(await deliver(reopened, { ...fixture(2), message: event.message }), 204);
  assert.equal(await deliver(reopened, { ...fixture(2), id: event.id }), 204);
  assert.deepEqual(reopened.calls, []);
});

test('bounds webhook bodies, including streaming overflow, and abandons slow bodies', async (t) => {
  const bridge = await start(t, { bodyTimeoutMs: 60 });
  const event = fixture();
  assert.equal(await deliver(bridge, event, { headers: { 'Content-Length': MAX_BODY + 1 }, raw: Buffer.alloc(0) }), 413);
  assert.equal(await deliver(bridge, event, { raw: Buffer.alloc(MAX_BODY + 1) }), 413);
  assert.equal(await deliver(bridge, event, { partial: true }), 408);
  assert.deepEqual(bridge.calls, []);
});

test('unexpected tool calls, provider size and model timeout cause no reply or second model call', async (t) => {
  for (const model of [
    () => completion({ content: 'Ignored', tool_calls: [{ function: { name: 'consultar_cargo', arguments: '{}' } }] }),
    () => new Response(new Uint8Array(MAX_RESPONSE_BYTES + 1)),
    waitForAbort
  ]) {
    const bridge = await start(t, { model, modelTimeoutMs: 40 });
    assert.equal(await deliver(bridge, fixture()), 204);
    await waitFor(() => bridge.statuses.length === 1);
    assert.deepEqual(bridge.statuses, ['model_failed']);
    assert.deepEqual(bridge.calls.map(({ url }) => url), [CHAT_URL]);
  }
});

test('ambiguous send timeout retains the claim across restarts without a second attempt', async (t) => {
  const dir = state(t);
  const bridge = await start(t, { dir, send: waitForAbort, sendTimeoutMs: 40 });
  assert.equal(await deliver(bridge, fixture()), 204);
  await waitFor(() => bridge.statuses.length === 1);
  assert.deepEqual(bridge.statuses, ['send_unconfirmed']);
  await bridge.close();
  assert.deepEqual(bridge.calls.map(({ url }) => url), [CHAT_URL, SEND_URL]);
  const reopened = await start(t, { dir });
  assert.equal(await deliver(reopened, fixture()), 204);
  assert.deepEqual(reopened.calls, []);
});


test('Redis: confirma la voz sin caption solo después de encolarla; falla cerrado si Redis no está disponible', async t => {
  const queued=[];let release;const latch=new Promise(r=>{release=r;});
  const bridge=await start(t,{cola:{claimReady:async()=>null,close:async()=>{},enqueue:async e=>{queued.push(e);await latch;if(queued.length>1)throw Error('unavailable');}}});
  const event=fixture(); event.message.text=null;event.message.attachments=[{type:'audio',mimeType:'audio/ogg; codecs=opus',url:'https://zernio.com/api/v1/whatsapp/media/123'}];
  let acknowledged=false;const first=deliver(bridge,event).then(s=>{acknowledged=true;return s;});
  await waitFor(()=>queued.length===1);assert.equal(acknowledged,false);release();assert.equal(await first,204);
  assert.equal(queued[0].attachments[0].type,'audio');assert.equal(queued[0].text,'');assert.equal(queued[0].conversationId,config.conversationId);
  assert.equal(await deliver(bridge,fixture(2)),503);assert.equal(bridge.calls.length,0);
});
