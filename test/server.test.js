'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { crearServidor } = require('../lib/server.ts');

async function conServidor(fn) {
  const { server, bandeja, casos, ingesta } = crearServidor();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const base = `http://127.0.0.1:${addr.port}`;
  try {
    await fn({ base, bandeja, casos, ingesta });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('GET /health responde ok y metricas iniciales', async () => {
  await conServidor(async ({ base }) => {
    const res = await fetch(`${base}/health`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, 'ok');
    assert.equal(body.service, 'al3-waterx');
    assert.equal(body.metricas.casos, 0);
  });
});

test('POST /api/whatsapp/webhook y POST /api/sip/event correlacionan en bandeja y dedupe', async () => {
  await conServidor(async ({ base }) => {
    const waPayload = {
      event: 'message.inbound',
      data: {
        messageId: 'wa-msg-001',
        conversationId: '+56911112222',
        from: '+56911112222',
        text: 'Mi medidor marca lectura alta',
        timestamp: '2026-12-06T03:00:00Z'
      }
    };
    const r1 = await fetch(`${base}/api/whatsapp/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(waPayload)
    });
    assert.equal(r1.status, 201);
    const b1 = await r1.json();
    assert.equal(b1.duplicado, false);

    // Mismo hilo/from por SIP debe correlacionarse y SIP con mismo callId deduparse
    const sipPayload = {
      callId: 'sip-call-001',
      sip: '+56911112222',
      transcript: 'Llamo por el mismo problema del medidor',
      startedAt: '2026-12-06T03:01:00Z'
    };
    const r2 = await fetch(`${base}/api/sip/event`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sipPayload)
    });
    assert.equal(r2.status, 201);
    const b2 = await r2.json();
    assert.equal(b2.casoId, b1.casoId);

    const rDup = await fetch(`${base}/api/sip/event`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sipPayload)
    });
    assert.equal(rDup.status, 200);
    assert.equal((await rDup.json()).duplicado, true);

    const rBandeja = await fetch(`${base}/api/bandeja`);
    assert.equal(rBandeja.status, 200);
    const list = await rBandeja.json();
    assert.equal(list.items.length, 1);
    assert.deepEqual(list.items[0].canales.sort(), ['sip', 'whatsapp']);
  });
});

test('POST /api/ingesta registra lectura de ESP32-CAM con idempotencia', async () => {
  await conServidor(async ({ base }) => {
    const lectura = {
      accountId: 'ACC-100',
      captureId: 'esp32-cap-01',
      value: 1245,
      unit: 'm3',
      evidence: { type: 'photo', legible: true, hash: 'esp32-cap-01' },
      takenAt: '2026-12-06T03:05:00Z'
    };
    const r1 = await fetch(`${base}/api/ingesta`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(lectura)
    });
    assert.equal(r1.status, 201);
    assert.equal((await r1.json()).creado, true);
    const r2 = await fetch(`${base}/api/ingesta`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(lectura)
    });
    assert.equal(r2.status, 200);
    assert.equal((await r2.json()).creado, false);
  });
});

test('GET /api/ingesta separa lecturas y metricas por accountId entre clientes', async () => {
  await conServidor(async ({ base }) => {
    await fetch(`${base}/api/ingesta`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        accountId: 'CLI-A',
        captureId: 'cap-a1',
        value: 500,
        unit: 'm3',
        evidence: { type: 'photo', legible: true, hash: 'h1' },
        takenAt: '2026-12-06T03:10:00Z'
      })
    });
    await fetch(`${base}/api/ingesta`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        accountId: 'CLI-B',
        captureId: 'cap-b1',
        value: 920,
        unit: 'm3',
        evidence: { type: 'photo', legible: true, hash: 'h2' },
        takenAt: '2026-12-06T03:12:00Z'
      })
    });

    const rA = await fetch(`${base}/api/ingesta?accountId=CLI-A`);
    assert.equal(rA.status, 200);
    const bodyA = await rA.json();
    assert.equal(bodyA.items.length, 1);
    assert.equal(bodyA.items[0].accountId, 'CLI-A');
    assert.equal(bodyA.metricas.totalLecturas, 1);
    assert.equal(bodyA.metricas.ultimaLectura.value, 500);

    const rAll = await fetch(`${base}/api/ingesta`);
    assert.equal(rAll.status, 200);
    const bodyAll = await rAll.json();
    assert.equal(bodyAll.items.length, 2);
    assert.equal(bodyAll.metricas.cuentas, 2);
  });
});
