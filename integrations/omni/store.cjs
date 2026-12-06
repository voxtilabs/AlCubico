'use strict';

const MAX_HISTORY_TURNS = 24;
const MAX_TURN_CHARS = 1000;
const MAX_BODY_BYTES = 64 * 1024;
const ISO_WITH_ZONE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/u;

function validId(value) {
  return typeof value === 'string' && value.trim() !== '' && value.isWellFormed()
    && Buffer.byteLength(value) <= 256 && !/[\x00-\x1f\x7f]/u.test(value);
}

function normalizeTime(value) {
  const ms = value instanceof Date ? value.getTime()
    : Number.isSafeInteger(value) ? value
      : typeof value === 'string' && ISO_WITH_ZONE.test(value) ? Date.parse(value) : NaN;
  if (!(ms >= 0 && ms < 253402300800000)) throw new TypeError('Omni: fecha invalida.');
  return typeof value === 'string' ? value : new Date(ms).toISOString();
}

// COPY data is not part of a SQL statement or a psql command. Base64 cannot
// add delimiters, extra rows or a COPY terminator to stdin.
function script(input, statement) {
  const payload = Buffer.from(JSON.stringify(input), 'utf8').toString('base64');
  return `\\set QUIET 1
\\set ON_ERROR_STOP on
BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL search_path = pg_catalog, pg_temp;
CREATE TEMP TABLE omni_input (payload text) ON COMMIT DROP;
COPY pg_temp.omni_input (payload) FROM STDIN;
${payload}
\\.
${statement}
COMMIT;
`;
}

const INPUT = `input AS (
  SELECT convert_from(decode(payload, 'base64'), 'UTF8')::jsonb AS data
  FROM pg_temp.omni_input
)`;

const INSERT_WHATSAPP = `WITH ${INPUT}
INSERT INTO public.omni_wa_messages
  (case_id, account_id, source_account, source_chat, source_message, actor, occurred_at, body)
SELECT b.case_id, b.account_id, b.zernio_account, b.zernio_chat,
       i.data->>'sourceMessage', i.data->>'actor', (i.data->>'at')::timestamptz, i.data->>'text'
FROM input AS i JOIN public.omni_wa_bindings AS b
  ON b.zernio_account = i.data->>'sourceAccount' AND b.zernio_chat = i.data->>'sourceChat'
WHERE b.active
ON CONFLICT (source_account, source_chat, source_message) DO NOTHING;`;

// A fresh snapshot after INSERT sees the original row even if it was written
// by a concurrent delivery that INSERT waited for. Never update on a replay.
const WHATSAPP_TARGET = `SELECT b.case_id, b.account_id
FROM input AS i JOIN public.omni_wa_bindings AS b
  ON b.zernio_account = i.data->>'sourceAccount' AND b.zernio_chat = i.data->>'sourceChat'
JOIN public.omni_wa_messages AS m
  ON (m.source_account, m.source_chat, m.source_message, m.case_id, m.account_id) =
     (b.zernio_account, b.zernio_chat, i.data->>'sourceMessage', b.case_id, b.account_id)
WHERE b.active`;

const VOICE_TARGET = `SELECT b.case_id, b.account_id
FROM input AS i JOIN public.omni_voice_bindings AS b
  ON b.source_tenant = i.data->>'tenant' AND b.source_agent = i.data->>'agent'
  AND b.source_call = i.data->>'callId'`;

function context(target) {
  return `WITH ${INPUT}, target AS (${target})
SELECT jsonb_build_object('caseId', t.case_id, 'accountId', t.account_id, 'history', COALESCE((
  SELECT jsonb_agg(jsonb_build_object(
    'channel', channel, 'actor', actor, 'text', body,
    'at', to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.' ||
      CASE WHEN extract(microseconds FROM occurred_at)::int % 1000 = 0 THEN 'MS' ELSE 'US' END) || 'Z'
  ) ORDER BY occurred_at, channel, source_account, source_chat, source_message, turn_number)
  FROM (
    (SELECT m.occurred_at, 'whatsapp' AS channel, m.actor, left(m.body, ${MAX_TURN_CHARS}) AS body,
            m.source_account, m.source_chat, m.source_message, 0::bigint AS turn_number
     FROM public.omni_wa_messages AS m
     WHERE (m.case_id, m.account_id) = (t.case_id, t.account_id) AND m.body ~ '[^[:space:]]'
     ORDER BY m.occurred_at DESC, m.source_account DESC, m.source_chat DESC, m.source_message DESC
     LIMIT ${MAX_HISTORY_TURNS})
    UNION ALL
    SELECT c.occurred_at + turn.offset_seconds::double precision * interval '1 second',
           'sip', j.value->>'speaker', left(j.value->>'text', ${MAX_TURN_CHARS}),
           c.source_tenant, c.source_agent, c.source_call, j.ordinality
    FROM public.sip_case_calls AS c
    CROSS JOIN LATERAL jsonb_array_elements(c.transcript) WITH ORDINALITY AS j(value, ordinality)
    CROSS JOIN LATERAL (SELECT CASE WHEN jsonb_typeof(j.value->'offsetSeconds') = 'number'
                                    THEN (j.value->>'offsetSeconds')::numeric END AS offset_seconds) AS turn
    WHERE (c.case_id, c.account_id) = (t.case_id, t.account_id) AND isfinite(c.occurred_at)
      AND j.value->>'speaker' IN ('customer', 'agent') AND jsonb_typeof(j.value->'text') = 'string'
      AND (j.value->>'text') ~ '[^[:space:]]' AND turn.offset_seconds BETWEEN 0 AND 253402300800
    ORDER BY occurred_at DESC, channel DESC, source_account DESC, source_chat DESC, source_message DESC, turn_number DESC
    LIMIT ${MAX_HISTORY_TURNS}
  ) AS recent
), '[]'::jsonb))
FROM target AS t;`;
}

const INBOUND = `${INSERT_WHATSAPP}\n${context(WHATSAPP_TARGET)}`;
const OUTBOUND = `${INSERT_WHATSAPP}\nWITH ${INPUT} SELECT to_jsonb(EXISTS (${WHATSAPP_TARGET}));`;
// Resolve the active binding again; account identifiers in user text never select data.
const FACTS_BODY = `json_build_object('caso', json_build_object('folio',c.case_id,'estado',c.status,'cargo_bloqueado',c.billing_blocked),
 'documentos_ultimos_6',coalesce((SELECT json_agg(x ORDER BY x.periodo DESC,x.folio) FROM (
   SELECT b.folio,to_char(b.period,'YYYY-MM') periodo,b.due_date vencimiento,b.service_amount_clp servicio_clp,b.total_clp total_clp,b.payment_status pago
   FROM public.client_bills b WHERE b.account_id=t.account_id ORDER BY b.period DESC,b.folio LIMIT 6)x),'[]'),
 'lecturas_ultimas_3',coalesce((SELECT json_agg(x ORDER BY x.fecha DESC) FROM (
   SELECT r.taken_at fecha,r.legible,CASE WHEN r.legible THEN r.value END m3 FROM public.readings r WHERE r.account_id=t.account_id
   ORDER BY r.taken_at DESC,r.reading_id DESC LIMIT 3)x),'[]'))`;
const CUSTOMER_FACTS = `WITH ${INPUT}, target AS (${WHATSAPP_TARGET})
SELECT ${FACTS_BODY} FROM target t
 JOIN public.cases c ON (c.case_id,c.account_id)=(t.case_id,t.account_id);`;
// Read-only case context for a WhatsApp callback request: the link resolves
// through the message already stored, never through client-provided IDs.
const CALLBACK_CONTEXT = `WITH ${INPUT}, target AS (${WHATSAPP_TARGET})
SELECT json_build_object('linked',true,'caseId',t.case_id,'accountId',t.account_id,'name',(SELECT a.name FROM public.accounts a WHERE a.account_id=t.account_id),
 'history',COALESCE((SELECT jsonb_agg(jsonb_build_object('canal','whatsapp','actor',w.actor,'texto',w.texto) ORDER BY w.occurred_at,w.source_account,w.source_chat,w.source_message)
   FROM (SELECT actor,left(body,450) AS texto,occurred_at,source_account,source_chat,source_message FROM public.omni_wa_messages
     WHERE (case_id,account_id)=(t.case_id,t.account_id) AND body ~ '[^[:space:]]'
     ORDER BY occurred_at DESC,source_account DESC,source_chat DESC,source_message DESC LIMIT 8) w),'[]'::jsonb),
 'facts',(SELECT ${FACTS_BODY} FROM public.cases c WHERE (c.case_id,c.account_id)=(t.case_id,t.account_id)))
FROM target t;`;
// Insert-or-ignore, then read back: a call already bound to another case never
// gets reassigned.
const BIND_VOICE = `WITH ${INPUT}, target AS (${WHATSAPP_TARGET})
INSERT INTO public.omni_voice_bindings(source_tenant,source_agent,source_call,case_id,account_id,verified_at)
SELECT i.data->>'tenant', i.data->>'agent', i.data->>'callId', t.case_id, t.account_id, now()
FROM input i JOIN target t ON true
ON CONFLICT (source_tenant, source_call) DO NOTHING;
WITH ${INPUT}, target AS (${WHATSAPP_TARGET})
SELECT json_build_object('bound',(b.case_id,b.account_id)=(t.case_id,t.account_id),'caseId',t.case_id)
FROM input i JOIN target t ON true
JOIN public.omni_voice_bindings b ON b.source_tenant=i.data->>'tenant' AND b.source_call=i.data->>'callId';`;
// Web call requests: one provisional account, one fresh case per request.
// The account never holds customer data and is never attached to a supply.
const WEB_ACCOUNT = 'WX-900001';
const WEB_CASE = `INSERT INTO public.accounts(account_id,name,address,meter,tariff)
VALUES ('${WEB_ACCOUNT}','Contacto web (no verificado)','Sin dirección','Sin medidor','residencial')
ON CONFLICT (account_id) DO NOTHING;
WITH ${INPUT}
INSERT INTO public.cases(case_id,account_id,subject,subject_key)
SELECT i.data->>'caseId','${WEB_ACCOUNT}',i.data->>'subject',i.data->>'subjectKey' FROM input i
WHERE EXISTS (SELECT 1 FROM public.accounts a WHERE a.account_id='${WEB_ACCOUNT}' AND a.name='Contacto web (no verificado)')
ON CONFLICT (case_id) DO NOTHING;
WITH ${INPUT}
SELECT json_build_object('caseId',c.case_id,'accountId',c.account_id)
FROM input i JOIN public.cases c ON (c.case_id,c.account_id)=(i.data->>'caseId','${WEB_ACCOUNT}');`;
const WEB_BIND = `WITH ${INPUT}
INSERT INTO public.omni_voice_bindings(source_tenant,source_agent,source_call,case_id,account_id,verified_at)
SELECT i.data->>'tenant', i.data->>'agent', i.data->>'callId', c.case_id, c.account_id, now()
FROM input i JOIN public.cases c ON (c.case_id,c.account_id)=(i.data->>'caseId','${WEB_ACCOUNT}')
ON CONFLICT (source_tenant, source_call) DO NOTHING;
WITH ${INPUT}
SELECT json_build_object('case',EXISTS(SELECT 1 FROM public.cases c WHERE (c.case_id,c.account_id)=(i.data->>'caseId','${WEB_ACCOUNT}')),
 'bound',(b.case_id,b.account_id)=(i.data->>'caseId','${WEB_ACCOUNT}'))
FROM input i LEFT JOIN public.omni_voice_bindings b ON b.source_tenant=i.data->>'tenant' AND b.source_call=i.data->>'callId';`;
function webCaseId(requestId) {
  let h = 0;
  for (let i = 0; i < requestId.length; i++) h = (h * 31 + requestId.charCodeAt(i)) >>> 0;
  return `C-900000-${100000 + h % 900000}`;
}
const VOICE_CONTEXT = context(VOICE_TARGET);

// query must send SQL to psql -AtX via stdin, and reject on a failed process
// without logging SQL, stdout or stderr (all can contain sensitive data).
function crearStore({ query } = {}) {
  if (typeof query !== 'function') throw new TypeError('Omni: query requerida.');

  async function run(input, statement) {
    try {
      const output = (await query(script(input, statement))).trim();
      return output === '' ? null : JSON.parse(output);
    } catch {
      throw new Error('Omni: consulta a PostgreSQL fallida.');
    }
  }

  async function save(event, actor, statement) {
    const { sourceAccount, sourceChat, sourceMessage, at, text } = event ?? {};
    if (![sourceAccount, sourceChat, sourceMessage].every(validId) || typeof text !== 'string'
        || text.includes('\0') || !text.isWellFormed() || Buffer.byteLength(text) > MAX_BODY_BYTES) {
      throw new TypeError('Omni: mensaje no valido.');
    }
    return run({ sourceAccount, sourceChat, sourceMessage, at: normalizeTime(at), text, actor }, statement);
  }

  return {
    async isLinked({sourceAccount,sourceChat}) {
      if(![sourceAccount,sourceChat].every(validId))return false;
      return run({sourceAccount,sourceChat},`WITH ${INPUT} SELECT to_jsonb(EXISTS(SELECT 1 FROM input i JOIN public.omni_wa_bindings b ON b.zernio_account=i.data->>'sourceAccount' AND b.zernio_chat=i.data->>'sourceChat' WHERE b.active));`);
    },
    async latestMeterPhoto({sourceAccount,sourceChat,sourceMessage}) {
      if (![sourceAccount,sourceChat,sourceMessage].every(validId)) return null;
      return run({sourceAccount,sourceChat,sourceMessage},`WITH ${INPUT}, target AS (${WHATSAPP_TARGET})
        SELECT json_build_object('caseId',t.case_id,'accountId',t.account_id,'photo',
          (SELECT json_build_object('mime',p.mime,'content',replace(encode(p.picture,'base64'),chr(10),''))
           FROM public.client_meter_photos p WHERE p.account_id=t.account_id ORDER BY p.taken_at DESC,p.id LIMIT 1)) FROM target t`);
    },
    async customerBill({sourceAccount,sourceChat,sourceMessage,period}) {
      if (![sourceAccount,sourceChat,sourceMessage].every(validId) || (period !== undefined && !/^20[0-9]{2}-(0[1-9]|1[0-2])$/.test(period))) return null;
      const scope = `FROM public.client_bills b WHERE b.account_id=t.account_id AND (SELECT i.data->>'period' IS NULL FROM input i OR to_char(b.period,'YYYY-MM')=(SELECT i.data->>'period' FROM input i))`;
      return run({sourceAccount,sourceChat,sourceMessage,...(period?{period}:{})},`WITH ${INPUT}, target AS (${WHATSAPP_TARGET})
        SELECT json_build_object('caseId',t.case_id,'accountId',t.account_id,
          'folio',(SELECT b.folio ${scope} ORDER BY b.period DESC,b.folio LIMIT 1),
          'bill',(SELECT json_build_object('folio',b.folio,'periodo',to_char(b.period,'YYYY-MM'),'vencimiento',b.due_date,'total_clp',b.total_clp,'pago',b.payment_status,'content',replace(encode(b.pdf,'base64'),chr(10),'')) ${scope} AND b.pdf IS NOT NULL
            ORDER BY (b.payment_status='unpaid') DESC,b.period DESC,b.folio LIMIT 1)) FROM target t`);
    },
    inbound: (event) => save(event, 'customer', INBOUND),
    customerFacts: (event) => run({sourceAccount:event.sourceAccount,sourceChat:event.sourceChat,sourceMessage:event.sourceMessage}, CUSTOMER_FACTS),
    async callbackContext({sourceAccount,sourceChat,sourceMessage} = {}) {
      if (![sourceAccount, sourceChat, sourceMessage].every(validId)) return null;
      return run({sourceAccount, sourceChat, sourceMessage}, CALLBACK_CONTEXT);
    },
    async bindVoiceCall({sourceAccount,sourceChat,sourceMessage,tenant,agent,callId} = {}) {
      if (![sourceAccount, sourceChat, sourceMessage, tenant, agent, callId].every(validId)) return null;
      return run({sourceAccount, sourceChat, sourceMessage, tenant, agent, callId}, BIND_VOICE);
    },
    async webCase({requestId, topic} = {}) {
      if (typeof requestId !== 'string' || !/^[0-9a-f-]{8,64}$/iu.test(requestId) ||
        typeof topic !== 'string' || !/^[a-z]{1,24}$/u.test(topic)) return null;
      const caseId = webCaseId(requestId.toLowerCase());
      return run({caseId, subject: `Solicitud de llamada web · ${topic}`.slice(0, 200), subjectKey: 'web-' + caseId.slice(-6)}, WEB_CASE);
    },
    async webBind({caseId, callId, tenant, agent} = {}) {
      if (![caseId, callId, tenant, agent].every(validId) || !/^C-900000-[0-9]{6}$/u.test(caseId)) return null;
      return run({caseId, callId, tenant, agent}, WEB_BIND);
    },
    outbound: (event) => save(event, 'agent', OUTBOUND),
    async voiceContext(call) {
      const { tenant, agent, callId } = call ?? {};
      if (![tenant, agent, callId].every(validId)) return null;
      return run({ tenant, agent, callId }, VOICE_CONTEXT);
    },
  };
}

module.exports = { crearStore };
