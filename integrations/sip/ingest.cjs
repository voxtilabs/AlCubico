#!/usr/bin/env node
'use strict';

const { execFile } = require('node:child_process');
const { isAbsolute } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { parseArgs } = require('node:util');

const MAX_ROWS = 1000;
const MAX_TURN_BYTES = 16 * 1024;
const MAX_TRANSCRIPT_BYTES = 512 * 1024;

const ERRORS = Object.freeze({
  INVALID_ARGS: 'Indica --call-id, --case-id y --account-id, una vez cada uno.',
  DISABLED: 'Importador desactivado: requiere SIP_INGEST_ENABLED=1.',
  CONFIG: 'Configura SIP_VOXIA_TENANT, SIP_VOXIA_AGENT, SIP_VOXIA_TRUNK y PGDATABASE; la ruta SQLite debe ser absoluta.',
  SOURCE_SCOPE: 'La llamada no existe en el origen configurado o esta fuera del alcance.',
  INCOMPLETE: 'La llamada no esta completada.',
  SOURCE_TIME: 'Marca de tiempo invalida: se requiere epoch en segundos.',
  EMPTY: 'La llamada no tiene turnos de texto utilizables.',
  LIMIT: 'La llamada excede los limites de importacion.',
  SOURCE_TEXT: 'La llamada contiene un turno de texto invalido.',
  SQLITE: 'No se pudo leer el origen SQLite.',
  CASE_MISMATCH: 'El caso no existe o no pertenece a la cuenta indicada.',
  REPLAY: 'La llamada ya fue vinculada; no se modifico la vinculacion.',
  POSTGRES: 'No se pudo confirmar la escritura en PostgreSQL.',
});

class IngestError extends Error {
  constructor(code) {
    super(ERRORS[code]);
    this.code = code;
  }
}

function validId(value) {
  return typeof value === 'string' && value.length > 0 && value === value.trim()
    && Buffer.byteLength(value) <= 200 && !/[\x00-\x1f\x7f]/u.test(value);
}

function epoch(value) {
  if (!Number.isFinite(value) || value < 0 || value >= 253402300800) {
    throw new IngestError('SOURCE_TIME');
  }
  return value;
}

function isoFromEpoch(seconds) {
  const whole = Math.floor(seconds);
  const micros = Math.round((seconds - whole) * 1e6);
  return new Date((whole + Math.floor(micros / 1e6)) * 1000).toISOString()
    .replace('.000Z', `.${String(micros % 1e6).padStart(6, '0')}Z`);
}

function readVoxiaCall({ sqlitePath, tenant, agent, trunk, callId }) {
  let db;
  try {
    db = new DatabaseSync(sqlitePath, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 3000; BEGIN;');
    const calls = db.prepare(`
      SELECT CAST(agent_id AS TEXT) AS agent, channel, started, ended, status
      FROM calls WHERE id COLLATE BINARY = ? AND tenant_id COLLATE BINARY = ?
      LIMIT 2
    `).all(callId, tenant);
    const call = calls[0];
    // Entrantes: PJSIP/<troncal>-<id>. Salientes pedidas a la API: PJSIP/<destino>@<troncal>-<id>.
    const point = trunk.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const scoped = typeof call?.channel === 'string'
      ? new RegExp(`^PJSIP/(?:\\+?[1-9][0-9]{7,14}@)?${point}-[0-9a-f]+$`, 'iu').exec(call.channel)
      : null;
    if (calls.length !== 1 || call.agent !== agent || !scoped) {
      throw new IngestError('SOURCE_SCOPE');
    }
    if (call.status !== 'completed') throw new IngestError('INCOMPLETE');
    const started = epoch(call.started);
    if (epoch(call.ended) < started) throw new IngestError('SOURCE_TIME');

    // Never return text from another tenant. Numeric markers reject oversized or NUL text.
    const rows = db.prepare(`
      SELECT CAST(tenant_id AS TEXT) AS tenant, role, created,
        CASE WHEN tenant_id COLLATE BINARY = ? AND role COLLATE BINARY IN ('user', 'assistant')
                       AND typeof(text) = 'text'
             THEN CASE WHEN length(CAST(text AS BLOB)) > ? THEN 1
                       WHEN instr(text, char(0)) > 0 THEN 2
                       ELSE text END
        END AS payload
      FROM turns WHERE call_id COLLATE BINARY = ? ORDER BY created, id LIMIT ?
    `).iterate(tenant, MAX_TURN_BYTES, callId, MAX_ROWS + 1);

    const transcript = [];
    let scanned = 0;
    let bytes = 2; // []
    for (const row of rows) {
      if (++scanned > MAX_ROWS) throw new IngestError('LIMIT');
      if (row.tenant !== tenant) throw new IngestError('SOURCE_SCOPE');
      if (row.payload === 1) throw new IngestError('LIMIT');
      if (row.payload === 2) throw new IngestError('SOURCE_TEXT');
      if (row.payload === null || row.payload.trim() === '') continue;
      const created = epoch(row.created);
      if (created < started) throw new IngestError('SOURCE_TIME');
      const turn = {
        speaker: row.role === 'user' ? 'customer' : 'agent',
        offsetSeconds: Math.round((created - started) * 1e6) / 1e6,
        text: row.payload,
      };
      bytes += Buffer.byteLength(JSON.stringify(turn)) + (transcript.length > 0 ? 1 : 0);
      if (bytes > MAX_TRANSCRIPT_BYTES) throw new IngestError('LIMIT');
      transcript.push(turn);
    }
    if (!transcript.length) throw new IngestError('EMPTY');
    return { occurredAt: isoFromEpoch(started), transcript };
  } catch (error) {
    if (error instanceof IngestError) throw error;
    throw new IngestError('SQLITE');
  } finally {
    db?.close();
  }
}

function writeLink(data, env, requireBinding = false) {
  // COPY keeps values out of argv, SQL statements and psql interpolation.
  const payload = Buffer.from(JSON.stringify(data), 'utf8').toString('base64');
  const sql = `BEGIN;
SET LOCAL search_path = pg_catalog, pg_temp;
SET LOCAL statement_timeout = '10s';
SET LOCAL lock_timeout = '5s';
CREATE TEMP TABLE sip_import_payload (body text) ON COMMIT DROP;
COPY pg_temp.sip_import_payload (body) FROM STDIN;
${payload}
\\.
WITH input AS (
  SELECT decoded.*
  FROM pg_temp.sip_import_payload AS p,
       jsonb_to_record(convert_from(decode(p.body, 'base64'), 'UTF8')::jsonb)
       AS decoded(case_id text, account_id text, source_tenant text, source_agent text,
                  source_call text, occurred_at timestamptz, transcript jsonb)
), target AS (
  SELECT i.* FROM input AS i JOIN public.cases AS c USING (case_id, account_id)
  ${requireBinding ? `JOIN public.omni_voice_bindings AS b USING (case_id, account_id, source_tenant, source_agent, source_call)
  FOR SHARE OF b` : ''}
), inserted AS (
  INSERT INTO public.sip_case_calls
    (case_id, account_id, source_tenant, source_agent, source_call, occurred_at, transcript)
  SELECT case_id, account_id, source_tenant, source_agent, source_call, occurred_at, transcript FROM target
  ON CONFLICT (source_tenant, source_call) DO NOTHING
  RETURNING 1
)
SELECT CASE WHEN EXISTS (SELECT 1 FROM inserted) THEN 'linked'
            WHEN EXISTS (SELECT 1 FROM target) THEN 'replay'
            ELSE 'case_mismatch' END;
COMMIT;
`;
  return new Promise((resolve, reject) => {
    const child = execFile('psql', ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1'], {
      env: { ...env, PGCONNECT_TIMEOUT: '5', PGCLIENTENCODING: 'UTF8' },
      timeout: 30000,
      maxBuffer: 64 * 1024,
    }, (error, stdout) => {
      const status = stdout?.trim();
      if (!error && status === 'linked') resolve();
      else if (!error && status === 'replay') reject(new IngestError('REPLAY'));
      else if (!error && status === 'case_mismatch') reject(new IngestError('CASE_MISMATCH'));
      else reject(new IngestError('POSTGRES'));
    });
    child.stdin.on('error', () => { /* execFile reports an unsuccessful child. */ });
    child.stdin.end(sql, 'utf8');
  });
}

async function ingest({ callId, caseId, accountId }, env = process.env, { requireBinding = false } = {}) {
  if (env.SIP_INGEST_ENABLED !== '1') throw new IngestError('DISABLED');
  if (!validId(callId) || !validId(caseId) || !/^C-[0-9]{6}-[0-9]{6}$/u.test(caseId)
      || !validId(accountId) || !/^WX-[0-9]{6}$/u.test(accountId)) throw new IngestError('INVALID_ARGS');
  const tenant = env.SIP_VOXIA_TENANT;
  const agent = env.SIP_VOXIA_AGENT;
  const trunk = env.SIP_VOXIA_TRUNK;
  const sqlitePath = env.SIP_VOXIA_DB ?? '/data/voxia.sqlite3';
  if (!validId(tenant) || !validId(agent) || !validId(trunk) || !/^[a-z0-9_-]{1,100}$/iu.test(trunk)
      || !validId(env.PGDATABASE) || !isAbsolute(sqlitePath) || sqlitePath.includes('\0')) {
    throw new IngestError('CONFIG');
  }

  const { occurredAt, transcript } = readVoxiaCall({ sqlitePath, tenant, agent, trunk, callId });
  await writeLink({
    case_id: caseId, account_id: accountId, source_tenant: tenant, source_agent: agent,
    source_call: callId, occurred_at: occurredAt, transcript,
  }, env, requireBinding);
}

async function main() {
  if (process.argv.length === 3 && process.argv[2] === '--help') {
    console.log('Uso: node integrations/sip/ingest.cjs --call-id ID --case-id C-NNNNNN-NNNNNN --account-id WX-NNNNNN');
    return;
  }
  let args;
  try {
    const { values } = parseArgs({ options: {
      'call-id': { type: 'string', multiple: true },
      'case-id': { type: 'string', multiple: true },
      'account-id': { type: 'string', multiple: true },
    } });
    const parts = ['call-id', 'case-id', 'account-id'].map((key) => values[key]);
    if (parts.some((part) => part?.length !== 1)) throw new IngestError('INVALID_ARGS');
    args = { callId: parts[0][0], caseId: parts[1][0], accountId: parts[2][0] };
  } catch {
    throw new IngestError('INVALID_ARGS');
  }
  await ingest(args);
  console.log('SIP: llamada vinculada.');
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`SIP: ${error instanceof IngestError ? error.message : 'Error de importacion.'}`);
    process.exitCode = error.code === 'INVALID_ARGS' || error.code === 'CONFIG' || error.code === 'DISABLED' ? 2 : 1;
  });
}

module.exports = { ingest, readVoxiaCall };
