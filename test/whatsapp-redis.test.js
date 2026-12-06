'use strict';

const assert = require('node:assert/strict');
const { execFile, spawn, spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');
const test = require('node:test');
const { crearCola } = require('../integrations/whatsapp/cola-redis.cjs');

const exec = promisify(execFile);
const IMAGE = 'redis:7-alpine';
const DOCKER_HOST = 'unix:///var/run/docker.sock';
const dockerArgs = ['--host', DOCKER_HOST];
const isolatedEnv = { PATH: process.env.PATH, HOME: process.env.HOME, LC_ALL: 'C' };
const has = (file, args) => spawnSync(file, args, { env: isolatedEnv, timeout: 3_000, stdio: 'ignore' }).status === 0;
const local = has('redis-server', ['--version']) && has('redis-cli', ['--version']);
const docker = !local && has('docker', [...dockerArgs, 'image', 'inspect', IMAGE]);
const available = local || docker;
const required = process.env.WHATSAPP_REDIS_TEST_REQUIRED === '1';
const options = { skip: !available && !required && 'Redis local o imagen Docker redis:7-alpine no disponible', timeout: 45_000 };

function event(messageKey, overrides = {}) {
  return { accountId: 'acct-a', conversationId: 'chat-a', messageKey, eventKey: 'event-' + messageKey,
    sentAt: '2026-01-01T12:00:00.000Z', text: messageKey, attachments: [], ...overrides };
}

async function until(action, timeoutMs = 6_000) {
  const deadline = Date.now() + timeoutMs;
  do {
    const result = await action();
    if (result) return result;
    await delay(35);
  } while (Date.now() < deadline);
  assert.fail('No llego el estado esperado de Redis');
}

async function instance(t) {
  assert.ok(available, 'Instala redis-server/redis-cli 7 o precarga redis:7-alpine');
  const dir = mkdtempSync(join(tmpdir(), 'wxr-'));
  const storage = join(dir, 'data');
  mkdirSync(storage);
  // UNIX sockets have a short OS path limit, even when the test TMPDIR is long.
  const socketPath = local ? `${storage}/s` : '/data/s';
  const cliPath = local ? 'redis-cli' : join(dir, 'cli');
  const cidPath = join(dir, 'cid');
  if (docker) {
    writeFileSync(cliPath, '#!/bin/sh\nIFS= read -r cid < ' + shellQuote(cidPath) +
      `\nexec docker --host ${DOCKER_HOST} exec -i -e REDISCLI_AUTH "$cid" redis-cli "$@"\n`, { mode: 0o700 });
  }
  const command = (file, args) => exec(file, args, { env: isolatedEnv, timeout: 8_000 });
  const redis = async (...args) => JSON.parse((await command(cliPath, ['-s', socketPath, '-2', '--json', '-e', ...args])).stdout);
  let cid;
  let child;
  async function start() {
    const args = ['--port', '0', '--unixsocket', socketPath, '--unixsocketperm', '700', '--dir', local ? storage : '/data',
      '--appendonly', 'yes', '--appendfsync', 'always', '--save', ''];
    if (local) {
      child = spawn('redis-server', args, { env: isolatedEnv, stdio: 'ignore' });
      await once(child, 'spawn');
    } else {
      const result = await command('docker', [...dockerArgs, 'run', '-d', '--rm', '--pull', 'never', '--network', 'none',
        '--user', `${process.getuid()}:${process.getgid()}`, '--mount', `type=bind,src=${storage},dst=/data`,
        '--entrypoint', 'redis-server', IMAGE, ...args]);
      cid = result.stdout.trim();
      assert.match(cid, /^[a-f\d]{64}$/);
      writeFileSync(cidPath, cid + '\n', { mode: 0o600 });
    }
    await until(() => redis('PING').then((pong) => pong === 'PONG').catch(() => false));
  }
  async function stop() {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exit = once(child, 'exit');
      child.kill('SIGTERM');
      await exit;
    }
    if (cid) {
      await command('docker', [...dockerArgs, 'stop', '--time', '2', cid]);
      cid = undefined;
    }
  }
  t.after(async () => {
    try { await stop(); } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  await start();
  return { redis, start, stop, config: { socketPath, cliPath } };
}

function shellQuote(text) {
  return "'" + text.replaceAll("'", "'\\''") + "'";
}

function queues(t, db, config = {}) {
  const namespace = 'test:' + randomUUID();
  return async (overrides = {}) => {
    const queue = await crearCola({ ...db.config, namespace, debounceMs: 25, maxWaitMs: 100, ...config, ...overrides });
    t.after(() => queue.close());
    return queue;
  };
}

// Advance only the target head(s) in this isolated Redis instance instead of
// racing wall-clock deadlines against docker exec and the rest of the suite.
async function makeDue(db, namespace, id='', field='readyAt') {
  const n=await db.redis('EVAL', `local prefix=ARGV[1]; local count=0;
    for _,chat in ipairs(redis.call('ZRANGE',prefix..'ready',0,-1)) do
      local id=redis.call('LINDEX',prefix..'chat:'..chat,0);
      if id and (ARGV[2]=='' or ARGV[2]==id) then
        local k=prefix..'batch:'..id;
        if redis.call('HEXISTS',k,ARGV[3])==1 then
          redis.call('HSET',k,ARGV[3],0); redis.call('ZADD',prefix..'ready',0,chat); count=count+1;
        end
      end
    end; return count`, '0', namespace+':v1:', id, field);
  assert.ok(n>0,'No se encontró el lote con el plazo esperado');
}

const accepted = { accepted: true, duplicate: false };
const duplicate = { accepted: true, duplicate: true };

test('Redis: rechaza rediss y destinos no locales antes de ejecutar el CLI', async () => {
  const cliPath = '/redis-cli-no-debe-ejecutarse';
  for (const url of ['rediss://:secret-sintetico@127.0.0.1', 'redis://:secret-sintetico@redis.example.invalid']) {
    await assert.rejects(crearCola({ url, cliPath }), (err) => err instanceof TypeError && !String(err).includes('secret-sintetico'));
  }
});

// Read only the isolated instance's internal clock/schedule to assert exact
// deadlines without depending on host scheduling or waiting the full 15s.
test('Redis: defaults exactos de 4s/15s y el duplicado no mueve el plazo', options, async (t) => {
  const db = await instance(t);
  const namespace = 'timing';
  const queue = await crearCola({ ...db.config, namespace });
  t.after(() => queue.close());
  const prefix = namespace + ':v1:';

  await queue.enqueue(event('one'));
  const [batchKey] = await db.redis('KEYS', prefix + 'batch:*');
  const [first, initial] = (await db.redis('HMGET', batchKey, 'firstAt', 'readyAt')).map(Number);
  assert.equal(initial - first, 4_000);
  assert.equal(await queue.claimReady(), null);
  await delay(60);
  assert.deepEqual(await queue.enqueue(event('one')), duplicate);
  assert.equal(Number(await db.redis('HGET', batchKey, 'readyAt')), initial);
  await queue.enqueue(event('two'));
  assert.ok(Number(await db.redis('HGET', batchKey, 'readyAt')) > initial);

  // Age firstAt without sleeping or changing the Redis clock. The original
  // readyAt stays in the future, so a third event must be capped by firstAt.
  const aged = first - 12_000;
  await db.redis('HSET', batchKey, 'firstAt', String(aged));
  await queue.enqueue(event('three'));
  assert.equal(Number(await db.redis('HGET', batchKey, 'readyAt')), aged + 15_000);
});

test('Redis: dedup concurrente, partes ordenadas, y cuentas/chats paralelos sin mezcla', options, async (t) => {
  const db = await instance(t);
  const namespace='order-test';
  const make = queues(t, db, { namespace, debounceMs: 60_000, maxWaitMs: 120_000 });
  const a = await make();
  const b = await make();
  const data = event('one');
  const results = await Promise.all([a.enqueue(data), b.enqueue(data), a.enqueue(data)]);
  assert.equal(results.filter((entry) => !entry.duplicate).length, 1);
  assert.deepEqual(await a.enqueue(event('different', { eventKey: data.eventKey })), duplicate);
  assert.deepEqual(await a.enqueue(event('one', { eventKey: 'different' })), duplicate);
  const earlier = event('earlier', { sentAt: '2026-01-01T11:59:59Z', text: 'agua \u{1f4a7}\n',
    platformMessageId: 'wamid.synthetic-audio', attachments: [{ type: 'audio', ref: 'synthetic' }] });
  assert.deepEqual(await a.enqueue(earlier), accepted);
  assert.deepEqual(await a.enqueue(event('same-time')), accepted);
  assert.deepEqual(await a.enqueue(event('one', { conversationId: 'chat-b' })), accepted);
  assert.deepEqual(await a.enqueue(event('one', { accountId: 'acct-b' })), accepted);

  await makeDue(db,namespace);
  const [x, y] = await Promise.all([until(() => a.claimReady()), until(() => b.claimReady())]);
  const z = await until(() => a.claimReady());
  assert.equal(await b.claimReady(), null);
  assert.equal(new Set([x.id, y.id, z.id]).size, 3);
  const byScope = new Map([x, y, z].map((batch) => [`${batch.events[0].accountId}/${batch.events[0].conversationId}`, batch.events]));
  assert.deepEqual(byScope.get('acct-a/chat-a').map(({ messageKey }) => messageKey), ['earlier', 'one', 'same-time']);
  assert.deepEqual(byScope.get('acct-a/chat-a')[0], earlier);
  assert.deepEqual(byScope.get('acct-a/chat-b'), [event('one', { conversationId: 'chat-b' })]);
  assert.deepEqual(byScope.get('acct-b/chat-a'), [event('one', { accountId: 'acct-b' })]);
  assert.deepEqual(await Promise.all([a.ack(x), b.ack(y), a.ack(z)]), [true, true, true]);
  assert.equal(await a.ack(x), false);
  assert.deepEqual(await b.enqueue(data), duplicate);
});

test('Redis: lease exclusivo, renovacion y fencing tras recuperar el mismo lote', options, async (t) => {
  const db = await instance(t);
  const namespace='lease-test';
  const make = queues(t, db, {namespace, leaseMs:60_000});
  const a = await make();
  const b = await make();
  await a.enqueue(event('old'));
  const initial = await until(() => a.claimReady());
  await b.enqueue(event('next'));
  assert.equal(await b.claimReady(), null);
  await delay(25);
  const extended = await a.renew(initial);
  assert.ok(extended > initial.leaseUntil);
  assert.equal(await b.claimReady(), null);
  await makeDue(db,namespace,initial.id,'leaseUntil');
  const taken = await until(() => b.claimReady());
  assert.equal(taken.id, initial.id);
  assert.notEqual(taken.token, initial.token);
  assert.equal(taken.attempt, 2);
  assert.deepEqual(taken.events, initial.events);
  assert.equal(await a.ack(initial), false);
  assert.equal(await a.fail(initial), false);
  assert.equal(await a.retry(initial), false);
  assert.equal(await a.renew(initial), null);
  assert.equal(await b.ack(taken), true);
  const next = await until(() => a.claimReady());
  assert.deepEqual(next.events, [event('next')]);
  assert.equal(await a.ack(next), true);
});

test('Redis: retry difiere sin abrir el mismo chat, fail y agotamiento son terminales con TTL', options, async (t) => {
  const db = await instance(t);
  const namespace='retry-test';
  const queue = await queues(t, db, {namespace, leaseMs:60_000,maxAttempts:2,dedupTtlMs:60_000})();
  await queue.enqueue(event('retry'));
  const initial = await until(() => queue.claimReady());
  assert.equal(await queue.retry(initial, { delayMs: 60_000 }), true);
  await queue.enqueue(event('later'));
  assert.equal(await queue.claimReady(), null);
  await makeDue(db,namespace,initial.id);
  const second = await until(() => queue.claimReady());
  assert.equal(second.id, initial.id);
  assert.equal(second.attempt, 2);
  assert.equal(await queue.retry(second, { delayMs: 1 }), true);
  const later = await until(() => queue.claimReady());
  assert.deepEqual(later.events, [event('later')]);
  assert.equal(await queue.fail(later), true);
  assert.deepEqual(await queue.enqueue(event('retry')), duplicate);
  assert.deepEqual(await queue.enqueue(event('later')), duplicate);
  const ttl=await db.redis('PTTL',namespace+':v1:seen');assert.ok(ttl>0 && ttl<=60000);
  await db.redis('PEXPIRE',namespace+':v1:seen','1');
  await until(async () => (await queue.enqueue(event('later'))).duplicate === false);
  const afterTtl = await until(() => queue.claimReady());
  await makeDue(db,namespace,afterTtl.id,'leaseUntil');
  assert.equal(await queue.ack(afterTtl), false);
  const finalClaim = await until(() => queue.claimReady());
  assert.equal(finalClaim.id, afterTtl.id);
  assert.equal(finalClaim.attempt, 2);
  await makeDue(db,namespace,finalClaim.id,'leaseUntil');
  assert.equal(await queue.claimReady(), null);
  assert.deepEqual(await queue.enqueue(event('later')), duplicate);
});

test('Redis: AOF conserva pendientes, leases y dedup tras reiniciar la instancia aislada', options, async (t) => {
  const db = await instance(t);
  const make = queues(t, db, { leaseMs: 4_000 });
  const queue = await make();
  await queue.enqueue(event('done'));
  assert.equal(await queue.ack(await until(() => queue.claimReady())), true);
  await queue.enqueue(event('leased'));
  const leased = await until(() => queue.claimReady());
  await queue.enqueue(event('waiting'));
  await queue.close();
  await db.stop();
  await assert.rejects(queue.enqueue(event('closed')), { code: 'WHATSAPP_QUEUE_UNAVAILABLE' });
  await assert.rejects(make(), { code: 'WHATSAPP_QUEUE_UNAVAILABLE' });
  await db.start();
  const reopened = await make();
  assert.deepEqual(await reopened.enqueue(event('done')), duplicate);
  assert.deepEqual(await reopened.enqueue(event('waiting')), duplicate);
  assert.equal(await reopened.claimReady(), null);
  assert.equal(await reopened.ack(leased), true);
  const waiting = await until(() => reopened.claimReady());
  assert.deepEqual(waiting.events, [event('waiting')]);
  assert.equal(await reopened.ack(waiting), true);
});

test('Redis: namespaces aislados y limites no consumen la clave de dedup de un rechazo', options, async (t) => {
  const db = await instance(t);
  const q = await queues(t, db, { maxBatchEvents: 1, maxChatBatches: 1, maxQueuedBatches: 2, maxEventBytes: 300 })();
  const other = await queues(t, db)();
  await assert.rejects(crearCola({ ...db.config, dedupTtlMs: -1 }), RangeError);
  await assert.rejects(crearCola({ url: 'redis://:secret-sintetico@127.0.0.1/invalid' }), (err) => !String(err).includes('secret-sintetico'));
  await assert.rejects(q.enqueue(event('oversize', { attachments: [{ content: 'x'.repeat(500) }] })), RangeError);
  await assert.rejects(q.enqueue(event('bad-date', { sentAt: 'ayer' })), TypeError);
  await q.enqueue(event('one'));
  assert.deepEqual(await other.enqueue(event('one')), accepted);
  assert.deepEqual(await q.enqueue(event('one')), duplicate);
  await assert.rejects(q.enqueue(event('two')), { code: 'WHATSAPP_QUEUE_FULL' });
  await q.enqueue(event('other', { conversationId: 'chat-b' }));
  await assert.rejects(q.enqueue(event('third', { conversationId: 'chat-c' })), { code: 'WHATSAPP_QUEUE_FULL' });
  assert.equal(await q.ack(await until(() => q.claimReady())), true);
  const remaining = await until(() => q.claimReady());
  assert.equal(await q.ack(remaining), true);
  assert.deepEqual(await q.enqueue(event('two')), accepted);
  assert.deepEqual(await q.enqueue(event('third', { conversationId: 'chat-c' })), accepted);
  assert.deepEqual((await until(() => other.claimReady())).events, [event('one')]);
});
