'use strict';

const { createHash } = require('node:crypto');

const CASE = /^C-[0-9]{6}-[0-9]{6}$/;
const ACCOUNT = /^WX-[0-9]{6}$/;
const ZERNIO_ACCOUNT = /^[a-zA-Z0-9_-]{1,128}$/;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const REFERENCE = /^(?:[0-9]{1,8}|(?:BOL|REQ)-[0-9]{1,12})$/;
const WAMID = /^wamid\.[a-zA-Z0-9+/=_-]{1,500}$/;
const EVENT_ID = /^[a-zA-Z0-9_.:-]{1,256}$/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
const KINDS = new Set(['boleta_mensual', 'requerimiento_llamada']);
const OUTCOMES = new Set(['unknown', 'accepted', 'rejected']);
const STATUSES = new Set(['held', 'sent', 'failed', 'delivered', 'read']);
const valid = (pattern, value) => typeof value === 'string' && !/[\r\n]/.test(value) && pattern.test(value);
const validTime = (value) => valid(ISO_TIME, value) && Number.isFinite(Date.parse(value)) && !value.startsWith('0000') &&
  new Date(value.slice(0, 10)).toISOString().slice(0, 10) === value.slice(0, 10);
const hash = (value) => createHash('sha256').update(value).digest('hex');
const quote = (value) => value === null ? 'NULL' : `E'${value.replace(/\\/g, '\\\\').replace(/'/g, "''")}'`;
const fail = (code) => Object.assign(new Error(code), { code });

function makeTemplateStore({ query, zernioAccountId }) {
  if (typeof query !== 'function' || !valid(ZERNIO_ACCOUNT, zernioAccountId)) throw fail('not_configured');
  const provider = quote(zernioAccountId);

  async function run(sql) {
    try { return JSON.parse((await query(sql)).trim()); }
    catch (error) {
      if (error?.message?.includes('"template_attempts_zernio_message_key"')) throw fail('attempt_conflict');
      throw fail('templates_unavailable');
    }
  }

  async function listByCase({ caseId, accountId }) {
    // Passing null is an explicit privileged lookup; undefined is not.
    if (!valid(CASE, caseId) || (accountId !== null && !valid(ACCOUNT, accountId))) throw fail('invalid_scope');
    const result = await run(`SELECT coalesce((SELECT jsonb_build_object('attempts', coalesce((
      SELECT jsonb_agg(jsonb_build_object('attemptId', a.attempt_id, 'kind', a.kind, 'reference', a.reference,
        'status', coalesce(a.event_status, a.outcome), 'attemptedAt', a.attempted_at,
        'statusAt', coalesce(a.event_at, a.outcome_at)) ORDER BY a.attempted_at DESC, a.attempt_id)
      FROM (
        SELECT t.*, e.status AS event_status, e.status_at AS event_at
        FROM public.template_attempts t
        LEFT JOIN LATERAL (
          SELECT status, status_at FROM public.template_zernio_events e
          WHERE e.zernio_account_id = t.zernio_account_id AND e.message_key = t.message_key
          ORDER BY CASE e.status WHEN 'read' THEN 5 WHEN 'delivered' THEN 4 WHEN 'failed' THEN 3
            WHEN 'sent' THEN 2 ELSE 1 END DESC, e.status_at ASC, e.event_key ASC LIMIT 1
        ) e ON true
        WHERE t.case_id = c.case_id AND t.account_id = c.account_id AND t.zernio_account_id = ${provider}
        ORDER BY t.attempted_at DESC, t.attempt_id LIMIT 60
      ) a
    ), '[]'::jsonb)) FROM public.cases c
      WHERE c.case_id = ${quote(caseId)} ${accountId === null ? '' : `AND c.account_id = ${quote(accountId)}`}
    ), 'null'::jsonb)::text;`);
    return result;
  }

  async function recordAttempt(input) {
    const { attemptId, caseId, accountId, kind, attemptedAt, outcome, platformMessageId = null, reference = null } = input ?? {};
    if (!valid(UUID, attemptId) || !valid(CASE, caseId) || !valid(ACCOUNT, accountId) || !KINDS.has(kind) ||
        !validTime(attemptedAt) || !OUTCOMES.has(outcome) ||
        (reference !== null && (!valid(REFERENCE, reference) ||
          reference.startsWith(kind === 'boleta_mensual' ? 'REQ-' : 'BOL-'))) ||
        (outcome === 'accepted' ? !valid(WAMID, platformMessageId) : platformMessageId !== null)) throw fail('invalid_attempt');
    if (input.zernioAccountId !== zernioAccountId) throw fail('invalid_scope');
    const message = quote(platformMessageId === null ? null : hash(platformMessageId));
    // Preserve immutable case/attempt data, and allow only unknown -> settled.
    // A retry with the same data cannot change the outcome time or message.
    const result = await run(`WITH target AS (
      SELECT case_id, account_id FROM public.cases WHERE case_id = ${quote(caseId)} AND account_id = ${quote(accountId)}
    ), saved AS (
      INSERT INTO public.template_attempts AS t
        (attempt_id, case_id, account_id, kind, reference, attempted_at, outcome, zernio_account_id, message_key)
      SELECT ${quote(attemptId)}, case_id, account_id, ${quote(kind)}, ${quote(reference)},
        ${quote(attemptedAt)}::timestamptz, ${quote(outcome)}, ${provider}, ${message} FROM target
      ON CONFLICT (attempt_id) DO UPDATE SET
        outcome = CASE WHEN t.outcome = 'unknown' THEN excluded.outcome ELSE t.outcome END,
        outcome_at = CASE WHEN t.outcome = 'unknown' AND excluded.outcome <> 'unknown' THEN now() ELSE t.outcome_at END,
        message_key = coalesce(t.message_key, excluded.message_key)
      WHERE t.case_id = excluded.case_id AND t.account_id = excluded.account_id AND t.kind = excluded.kind
        AND t.reference IS NOT DISTINCT FROM excluded.reference
        AND t.attempted_at = excluded.attempted_at AND t.zernio_account_id = excluded.zernio_account_id
        AND (t.outcome = 'unknown' OR excluded.outcome = 'unknown'
          OR (t.outcome = excluded.outcome AND t.message_key IS NOT DISTINCT FROM excluded.message_key))
      RETURNING attempt_id, outcome
    ) SELECT coalesce((SELECT jsonb_build_object('attemptId', attempt_id, 'outcome', outcome) FROM saved),
      jsonb_build_object('error', CASE WHEN EXISTS (SELECT FROM target) THEN 'attempt_conflict' ELSE 'not_found' END))::text;`);
    if (result.error) throw fail(result.error);
    return result;
  }

  async function applyEvent({ eventId, accountId, platformMessageId, status, statusAt }) {
    if (accountId !== zernioAccountId) throw fail('invalid_scope');
    if (!valid(EVENT_ID, eventId) || !valid(WAMID, platformMessageId) || !STATUSES.has(status) || !validTime(statusAt)) {
      throw fail('invalid_event');
    }
    return run(`WITH saved AS (
      INSERT INTO public.template_zernio_events (zernio_account_id, event_key, message_key, status, status_at)
      VALUES (${provider}, ${quote(hash(eventId))}, ${quote(hash(platformMessageId))}, ${quote(status)}, ${quote(statusAt)}::timestamptz)
      ON CONFLICT (zernio_account_id, event_key) DO NOTHING RETURNING 1
    ) SELECT jsonb_build_object('duplicate', NOT EXISTS (SELECT FROM saved))::text;`);
  }

  return { listByCase, recordAttempt, applyEvent };
}

module.exports = { CASE, ZERNIO_ACCOUNT, EVENT_ID, WAMID, valid, validTime, makeTemplateStore };
