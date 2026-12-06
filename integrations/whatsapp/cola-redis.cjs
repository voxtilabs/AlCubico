'use strict';

const { spawn } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { isAbsolute } = require('node:path');

// All state transitions use Redis TIME and run atomically. The sorted set
// schedules only the head of each chat: ready time, retry time or lease expiry.
const SCRIPT = String.raw`
local schedule, live, seen, total = KEYS[1], KEYS[2], KEYS[3], KEYS[4]
local prefix, op = ARGV[1], ARGV[2]
local arg = cjson.decode(ARGV[3])
local clock = redis.call('TIME')
local now = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)

local function chatKey(chat) return prefix .. 'chat:' .. chat end
local function batchKey(id) return prefix .. 'batch:' .. id end
local function partsKey(id) return prefix .. 'parts:' .. id end

local function finish(chat, id)
  for _, raw in ipairs(redis.call('LRANGE', partsKey(id), 0, -1)) do
    local part = cjson.decode(raw)
    redis.call('SREM', live, part.m, part.e)
    redis.call('ZADD', seen, now + arg.dedupTtlMs, part.m, now + arg.dedupTtlMs, part.e)
  end
  local latest = redis.call('ZRANGE', seen, -1, -1, 'WITHSCORES')
  if latest[2] then redis.call('PEXPIREAT', seen, latest[2]) end
  redis.call('DEL', batchKey(id), partsKey(id))
  redis.call('LPOP', chatKey(chat))
  if redis.call('DECR', total) == 0 then redis.call('DEL', total) end
  local next = redis.call('LINDEX', chatKey(chat), 0)
  if next then
    redis.call('ZADD', schedule, redis.call('HGET', batchKey(next), 'readyAt'), chat)
  else
    redis.call('ZREM', schedule, chat)
  end
end

if op == 'enqueue' then
  local function duplicate(key)
    return redis.call('SISMEMBER', live, key) == 1 or
      tonumber(redis.call('ZSCORE', seen, key) or 0) > now
  end
  if duplicate(arg.m) or duplicate(arg.e) then return 'duplicate' end
  local expired = redis.call('ZRANGEBYSCORE', seen, '-inf', now, 'LIMIT', 0, 128)
  if #expired > 0 then redis.call('ZREM', seen, unpack(expired)) end
  if redis.call('SCARD', live) + redis.call('ZCARD', seen) + 2 > arg.maxDedupKeys then return 'full' end

  local queue = chatKey(arg.chat)
  local id = redis.call('LINDEX', queue, -1)
  local firstAt = now
  if id then
    local meta = redis.call('HMGET', batchKey(id), 'firstAt', 'readyAt', 'attempt', 'bytes')
    if tonumber(meta[3]) == 0 and now < tonumber(meta[2]) and
       tonumber(meta[4]) + arg.bytes <= arg.maxBatchBytes and
       redis.call('LLEN', partsKey(id)) < arg.maxBatchEvents then
      firstAt = tonumber(meta[1])
    else
      id = false
    end
  end
  local readyAt = math.min(now + arg.debounceMs, firstAt + arg.maxWaitMs)
  if not id then
    if tonumber(redis.call('GET', total) or 0) >= arg.maxQueuedBatches or
       redis.call('LLEN', queue) >= arg.maxChatBatches then return 'full' end
    id = arg.id
    redis.call('RPUSH', queue, id)
    redis.call('INCR', total)
    redis.call('HSET', batchKey(id), 'chat', arg.chat, 'firstAt', now, 'attempt', 0, 'bytes', 0)
  end
  redis.call('HSET', batchKey(id), 'readyAt', readyAt)
  redis.call('HINCRBY', batchKey(id), 'bytes', arg.bytes)
  redis.call('RPUSH', partsKey(id), cjson.encode({m=arg.m, e=arg.e, part=arg.part}))
  redis.call('SADD', live, arg.m, arg.e)
  if redis.call('LINDEX', queue, 0) == id then redis.call('ZADD', schedule, readyAt, arg.chat) end
  return 'accepted'
end

if op == 'claim' then
  -- Bound the work per poll if a backlog contains many exhausted leases.
  for i = 1, 8 do
    local chat = redis.call('ZRANGEBYSCORE', schedule, '-inf', now, 'LIMIT', 0, 1)[1]
    if not chat then return false end
    local id = redis.call('LINDEX', chatKey(chat), 0)
    local batch = batchKey(id)
    local attempt = tonumber(redis.call('HGET', batch, 'attempt'))
    if attempt >= arg.maxAttempts then
      finish(chat, id)
    else
      local deadline = now + arg.leaseMs
      redis.call('HSET', batch, 'attempt', attempt + 1, 'token', arg.token, 'leaseUntil', deadline)
      redis.call('ZADD', schedule, deadline, chat)
      local result = {id, arg.token, attempt + 1, deadline}
      for _, raw in ipairs(redis.call('LRANGE', partsKey(id), 0, -1)) do
        result[#result + 1] = cjson.decode(raw).part
      end
      return result
    end
  end
  return false
end

local batch = batchKey(arg.id)
local meta = redis.call('HMGET', batch, 'chat', 'token', 'leaseUntil', 'attempt')
local chat = meta[1]
if not chat or meta[2] ~= arg.token or tonumber(meta[3]) <= now then return false end
if op == 'renew' then
  local deadline = math.max(tonumber(meta[3]), now + arg.leaseMs)
  redis.call('HSET', batch, 'leaseUntil', deadline)
  redis.call('ZADD', schedule, deadline, chat)
  return deadline
end
if op == 'retry' and tonumber(meta[4]) < arg.maxAttempts then
  local readyAt = now + arg.delayMs
  redis.call('HDEL', batch, 'token', 'leaseUntil')
  redis.call('HSET', batch, 'readyAt', readyAt)
  redis.call('ZADD', schedule, readyAt, chat)
else
  finish(chat, arg.id)
end
return 'ok'
`;

function queueError(code, message) {
  return Object.assign(new Error(message), { code });
}

function unavailable() {
  return queueError('WHATSAPP_QUEUE_UNAVAILABLE', 'Redis no confirmo la operacion de la cola');
}

function integer(config, name, fallback, min, max) {
  const value = config[name] ?? fallback;
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new RangeError(`Cola Redis: ${name} fuera de rango`);
  return value;
}

function connection({ url, socketPath, cliPath = 'redis-cli' }) {
  if (typeof cliPath !== 'string' || (cliPath !== 'redis-cli' && !isAbsolute(cliPath))) {
    throw new TypeError('Cola Redis: cliPath debe ser absoluto');
  }
  const args = ['-2', '--json', '-e'];
  const env = { PATH: process.env.PATH, LC_ALL: 'C' };
  if (socketPath !== undefined) {
    if (url !== undefined || typeof socketPath !== 'string' || !isAbsolute(socketPath) || socketPath.includes('\0')) {
      throw new TypeError('Cola Redis: usa url o un socketPath absoluto');
    }
    args.push('-s', socketPath);
  } else {
    try {
      // The CLI does not verify hostnames; terminate TLS in a trusted local tunnel.
      if (typeof url !== 'string' || !/^redis:\/\//.test(url) || /[\s\u0000-\u001f\u007f]/.test(url)) throw new Error();
      const redis = new URL(url);
      const host = redis.hostname === 'localhost' ? '127.0.0.1' : redis.hostname.replace(/^\[|\]$/g, '');
      if (!['127.0.0.1', '::1'].includes(host) || redis.search || redis.hash ||
          !/^(?:\/(?:0|[1-9][0-9]?)?)?$/.test(redis.pathname)) throw new Error();
      const port = Number(redis.port || 6379);
      if (!port) throw new Error();
      args.push('-h', host, '-p', String(port), '-n', redis.pathname.slice(1) || '0');
      if (redis.username || redis.password) {
        const user = decodeURIComponent(redis.username);
        const password = decodeURIComponent(redis.password);
        if (!password || password.includes('\0') || /[\u0000-\u001f\u007f]/.test(user)) throw new Error();
        if (user) args.push('--user', user);
        env.REDISCLI_AUTH = password;
      }
    } catch {
      throw new TypeError('Cola Redis: url de conexion no valida');
    }
  }
  return { cliPath, args, env };
}

function runCli(target, args, input, timeoutMs, outputLimit) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(target.cliPath, [...target.args, ...args], { env: target.env, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch {
      reject(unavailable());
      return;
    }
    const output = [];
    let size = 0;
    let bad = false;
    const timer = setTimeout(() => {
      bad = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stdin.on('error', () => { if (input !== undefined) bad = true; });
    child.on('error', () => { bad = true; });
    child.stderr.on('data', () => { bad = true; });
    child.stdout.on('data', (data) => {
      size += data.length;
      if (size > outputLimit) {
        bad = true;
        child.kill('SIGKILL');
      } else {
        output.push(data);
      }
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (bad || code !== 0) return reject(unavailable());
      try {
        resolve(JSON.parse(Buffer.concat(output).toString('utf8')));
      } catch {
        reject(unavailable());
      }
    });
    child.stdin.end(input);
  });
}

function digest(...values) {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex');
}

function validId(value) {
  return typeof value === 'string' && value.trim().length > 0 && Buffer.byteLength(value) <= 256 &&
    !/[\u0000-\u001f\u007f]/.test(value);
}

function sentTime(value) {
  if (Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15) return value;
  if (typeof value === 'string' && value.length <= 35 && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(value)) {
    return Date.parse(value);
  }
  return NaN;
}

function normalize(event, maxEventBytes) {
  const { accountId, conversationId, messageKey, eventKey, platformMessageId, sentAt, text = '', attachments = [] } = event ?? {};
  if (![accountId, conversationId, messageKey, eventKey].every(validId) || !Number.isFinite(sentTime(sentAt)) ||
      (platformMessageId !== undefined && !validId(platformMessageId)) ||
      (typeof text !== 'string' && text !== null) || (text !== null && Buffer.byteLength(text) > maxEventBytes) ||
      !Array.isArray(attachments) || attachments.length > 32) {
    throw new TypeError('Cola Redis: evento normalizado no valido');
  }
  let part;
  try {
    part = JSON.stringify({ accountId, conversationId, messageKey, eventKey, platformMessageId, sentAt, text, attachments });
  } catch {
    throw new TypeError('Cola Redis: evento no serializable');
  }
  const bytes = Buffer.byteLength(part);
  if (bytes > maxEventBytes) throw new RangeError('Cola Redis: evento excede maxEventBytes');
  return { part, bytes, chat: digest(accountId, conversationId), m: 'm:' + digest(accountId, conversationId, messageKey),
    e: 'e:' + digest(accountId, conversationId, eventKey) };
}

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

async function crearCola(config = {}) {
  const namespace = config.namespace ?? 'waterx:whatsapp';
  if (typeof namespace !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,63}$/.test(namespace)) {
    throw new TypeError('Cola Redis: namespace no valido');
  }
  const target = connection(config);
  const debounceMs = integer(config, 'debounceMs', 4_000, 1, 60_000);
  const maxWaitMs = integer(config, 'maxWaitMs', 15_000, debounceMs, 120_000);
  const leaseMs = integer(config, 'leaseMs', 300_000, 100, 900_000);
  const maxAttempts = integer(config, 'maxAttempts', 4, 1, 20);
  const dedupTtlMs = integer(config, 'dedupTtlMs', 7 * 86_400_000, 100, 30 * 86_400_000);
  const maxEventBytes = integer(config, 'maxEventBytes', 16_384, 1, 131_072);
  const maxBatchBytes = integer(config, 'maxBatchBytes', 131_072, maxEventBytes, 524_288);
  const maxBatchEvents = integer(config, 'maxBatchEvents', 32, 1, 128);
  const maxChatBatches = integer(config, 'maxChatBatches', 8, 1, 64);
  const maxQueuedBatches = integer(config, 'maxQueuedBatches', 200, 1, 1_000);
  const maxDedupKeys = integer(config, 'maxDedupKeys', 100_000, 2, 1_000_000);
  const commandTimeoutMs = integer(config, 'commandTimeoutMs', 5_000, 100, 60_000);
  const maxCommands = integer(config, 'maxCommands', 16, 1, 128);
  const prefix = namespace + ':v1:';
  const keys = ['ready', 'live', 'seen', 'total'].map((suffix) => prefix + suffix);
  let closed = false;
  const inFlight = new Set();

  if (await runCli(target, ['PING'], undefined, commandTimeoutMs, 1024) !== 'PONG') throw unavailable();

  async function run(op, args) {
    if (closed) throw unavailable();
    if (inFlight.size >= maxCommands) throw queueError('WHATSAPP_QUEUE_FULL', 'Cola Redis saturada');
    // Event content and lease tokens go via stdin, not process arguments.
    const task = runCli(target, ['-x', 'EVAL', SCRIPT, String(keys.length), ...keys, prefix, op],
      JSON.stringify({ ...args, dedupTtlMs, maxAttempts, leaseMs }), commandTimeoutMs, maxBatchBytes * 8 + 65_536);
    inFlight.add(task);
    try {
      return await task;
    } finally {
      inFlight.delete(task);
    }
  }

  async function settle(op, batch, args = {}) {
    const { id, token } = batch ?? {};
    if (typeof id !== 'string' || !UUID.test(id) || typeof token !== 'string' || !UUID.test(token)) {
      throw new TypeError('Cola Redis: lote sin identificador o token validos');
    }
    return run(op, { id, token, ...args });
  }

  return {
    async enqueue(event) {
      const result = await run('enqueue', { ...normalize(event, maxEventBytes), id: randomUUID(), debounceMs, maxWaitMs,
        maxBatchBytes, maxBatchEvents, maxChatBatches, maxQueuedBatches, maxDedupKeys });
      if (result === 'full') throw queueError('WHATSAPP_QUEUE_FULL', 'Cola Redis saturada');
      if (result !== 'accepted' && result !== 'duplicate') throw unavailable();
      return { accepted: true, duplicate: result === 'duplicate' };
    },
    async claimReady() {
      const result = await run('claim', { token: randomUUID() });
      if (result === null) return null;
      const [id, token, attempt, leaseUntil, ...parts] = result;
      const events = parts.map((part) => JSON.parse(part)).sort((a, b) => sentTime(a.sentAt) - sentTime(b.sentAt));
      return { id, token, attempt, leaseUntil, events };
    },
    async ack(batch) { return (await settle('ack', batch)) === 'ok'; },
    async fail(batch) { return (await settle('fail', batch)) === 'ok'; },
    async retry(batch, options = {}) {
      const delayMs = integer(options, 'delayMs', 1_000, 0, 3_600_000);
      return (await settle('retry', batch, { delayMs })) === 'ok';
    },
    async renew(batch) { return await settle('renew', batch); },
    async close() {
      closed = true;
      await Promise.allSettled(inFlight);
    }
  };
}

module.exports = { crearCola };
