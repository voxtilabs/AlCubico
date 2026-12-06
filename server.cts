#!/usr/bin/env node
'use strict';

/**
 * AlCubico — servidor de demo local (Node puro, cero dependencias runtime).
 *
 * Sirve UI (dist/) y API JSON en el MISMO origen raíz (http://127.0.0.1:5173/),
 * sin el prefijo /waterx/. PostgreSQL real vía psql:
 *   - proceso hijo SIN shell (execFile, array de argumentos, sin interpolación);
 *   - SQL con datos de usuario entra por STDIN de psql (nunca por argv ni
 *     concatenado en un string de shell);
 *   - valores alfanuméricos validados (regex) antes de tocar SQL.
 *
 * Sin secretos: credenciales por variables de entorno (PGUSER/PGDATABASE/...).
 * Sin fallback silencioso: todo error de SQL responde 500 con el detalle.
 *
 * No es autenticación: /api/accounts/:id expone SOLO esa cuenta (proyección
 * limitada del cliente); la respuesta del admin y la solicitud de relectura
 * son acciones demo de bandeja, no operaciones reales.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';

const { execFile }: typeof import('node:child_process') = require('node:child_process');
const fs: typeof import('node:fs') = require('node:fs');
const http: typeof import('node:http') = require('node:http');
const path: typeof import('node:path') = require('node:path');

const PORT = Number(process.env.ALCUBICO_PORT || 5173);
const HOST = process.env.ALCUBICO_HOST || '127.0.0.1';
const DIST = path.resolve(__dirname, 'dist');

// psql local: por omisión dentro del contenedor demo vía docker exec (sin red
// expuesta). ALCUBICO_PSQL='psql' usa un psql del host si existiera.
const PSQL = process.env.ALCUBICO_PSQL
  ? { cmd: process.env.ALCUBICO_PSQL, prefixArgs: [] }
  : { cmd: 'docker', prefixArgs: ['exec', '-i', 'alcubico-demo-db', 'psql'] };

// Usuario/base fijos de la demo (no secretos); la contraseña no se necesita
// dentro del contenedor (unix socket, rol local). Para un psql de host se
// usan las variables PG* del entorno del proceso.
const PSQL_DB_ARGS = ['--username=alcubico', '--dbname=alcubico'];

type HttpError = Error & { statusCode?: number };
type Callback<T> = (...result: [error: HttpError, data: undefined] | [error: null, data: T]) => void;

/* ---------- Capa SQL: psql sin shell, parámetros como literales ---------- */

/** Literal de cadena SQL seguro (comillas simples dobladas). */
function sqlQuote(value: string) {
  const text = String(value);
  if (/[\0]/.test(text)) throw new Error('valor con byte nulo');
  return `'${text.replace(/'/g, "''")}'`;
}

/** Ejecuta SQL (sin datos de usuario) con psql. callback(err, stdout). */
function query(sql: string, done: Callback<string>) {
  const args = [...PSQL.prefixArgs, ...PSQL_DB_ARGS, '-X', '-v', 'ON_ERROR_STOP=1', '-A', '-t', '-F', '\t', '-c', sql];
  execFile(PSQL.cmd, args, { env: { ...process.env }, timeout: 15000, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
    if (err) return done(new Error(`psql falló: ${stderr && stderr.trim() ? stderr.trim() : err.message}`), undefined);
    done(null, stdout);
  });
}

/** SQL con datos de usuario por STDIN de psql (argv solo flags). */
function queryStdin(sql: string, done: Callback<string>) {
  const args = [...PSQL.prefixArgs, ...PSQL_DB_ARGS, '-X', '-v', 'ON_ERROR_STOP=1', '-A', '-t', '-F', '\t'];
  const child = execFile(PSQL.cmd, args, { env: { ...process.env }, timeout: 15000, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
    if (err) return done(new Error(`psql failed: ${stderr && stderr.trim() ? stderr.trim() : err.message}`), undefined);
    done(null, stdout);
  });
  child.stdin?.on('error', () => { /* psql cerrado antes: el callback de execFile reporta el error */ });
  child.stdin?.end(sql, 'utf8');
}

/* ------------------------- Lecturas y escrituras ------------------------- */

function parseRows(out: string) {
  if (!out) return [];
  return String(out).split('\n').filter((l) => l !== '').map((l) => l.split('\t'));
}

function rowEvent(f: string[]) {
  return { id: `db-${f[0]}`, at: f[1], channel: f[2], actor: f[3], kind: f[4], note: f[5] };
}

type Account = { accountId: string; name: string; address: string; meter: string; tariff: string };
type Reading = { readingId: string; takenAt: string; value: number; unit: string; legible: boolean };
type CaseEvent = ReturnType<typeof rowEvent>;
type ClientCase = { caseId: string; subject: string; status: string; billingBlocked: boolean; events: CaseEvent[] };
type AdminCase = ClientCase & {
  lastContact?: {at:string; channel:'whatsapp'|'sip'; note:string};
  accountId: string;
  address: string;
  reading: { previous: number; current: number | null };
};
type AccountProjection = { account: Account; readings: Reading[]; case: ClientCase | null };

/** GET /api/accounts/:id — cuenta + lecturas + caso PROYECTADO del cliente. */
function fetchAccount(accountId: string, done: Callback<AccountProjection | null>) {
  const sqlAccount = `SELECT account_id, name, address, meter, tariff FROM accounts WHERE account_id = ${sqlQuote(accountId)}`;
  query(sqlAccount, (err, out) => {
    if (err) return done(err, undefined);
    if (!out || !out.trim()) return done(null, null);
    const f = out.trim().split('\t');
    const account = { accountId: f[0], name: f[1], address: f[2], meter: f[3], tariff: f[4] };
    const sqlReadings = `SELECT reading_id, to_char(taken_at, 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), value, unit, legible
      FROM readings WHERE account_id = ${sqlQuote(accountId)} ORDER BY taken_at DESC`;
    query(sqlReadings, (err, out2) => {
      if (err) return done(err, undefined);
      const readings = parseRows(out2).map((r) => ({
        readingId: r[0], takenAt: r[1], value: Number(r[2]), unit: r[3], legible: r[4] === 't',
      }));
      fetchClientCase(accountId, (err, caso) => {
        if (err) return done(err, undefined);
        done(null, { account, readings, case: caso });
      });
    });
  });
}

/** Caso del cliente SIN eventos channel='internal' (notas internas fuera). */
function fetchClientCase(accountId: string, done: Callback<ClientCase | null>) {
  const sqlCase = `SELECT case_id, subject, status, billing_blocked
    FROM cases WHERE account_id = ${sqlQuote(accountId)}
    ORDER BY (status = 'resolved'), opened_at DESC LIMIT 1`;
  query(sqlCase, (err, out) => {
    if (err) return done(err, undefined);
    if (!out || !out.trim()) return done(null, null);
    const f = out.trim().split('\t');
    const caseId = f[0];
    const sqlEvents = `SELECT id, to_char(at, 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), channel, actor, kind, note
      FROM case_events WHERE case_id = ${sqlQuote(caseId)} AND channel <> 'internal'
      ORDER BY at, id`;
    query(sqlEvents, (err, out2) => {
      if (err) return done(err, undefined);
      done(null, {
        caseId,
        subject: f[1],
        status: f[2],
        billingBlocked: f[3] === 't',
        events: parseRows(out2).map(rowEvent),
      });
    });
  });
}

/** GET /api/cases — todos los casos y eventos (portal admin, con internal). */
function fetchCases(done: Callback<AdminCase[]>) {
  const sources: string[] = [];
  if (process.env.ALCUBICO_OMNI_ENABLED==='1') sources.push(`(SELECT occurred_at AS at, 'whatsapp' AS channel,left(body,200) AS note FROM public.omni_wa_messages WHERE (case_id,account_id)=(c.case_id,c.account_id) ORDER BY occurred_at DESC,source_message DESC LIMIT 1)`);
  if (process.env.ALCUBICO_SIP_ENABLED==='1') sources.push(`(SELECT occurred_at AS at, 'sip' AS channel,'Llamada con transcripción' AS note FROM public.sip_case_calls WHERE (case_id,account_id)=(c.case_id,c.account_id) ORDER BY occurred_at DESC,source_call DESC LIMIT 1)`);
  const preview=sources.length?`(SELECT row_to_json(last_event)::text FROM (${sources.join(' UNION ALL ')}) last_event ORDER BY at DESC,channel LIMIT 1)`:'NULL';
  const sqlCases = `SELECT case_id, c.account_id, c.subject, c.status, c.billing_blocked, a.address, ${preview}
    FROM cases c JOIN accounts a ON a.account_id = c.account_id
    ORDER BY (c.status = 'resolved'), c.opened_at DESC`;
  query(sqlCases, (err, out) => {
    if (err) return done(err, undefined);
    const casos = parseRows(out).map<AdminCase>((f) => ({
      caseId: f[0], accountId: f[1], subject: f[2], status: f[3], billingBlocked: f[4] === 't', address: f[5], events: [], lastContact: f[6] ? JSON.parse(f[6]) : undefined,
      reading: { previous: 0, current: null },
    }));
    let pending = casos.length;
    if (pending === 0) return done(null, []);
    let failed = false;
    for (const c of casos) {
      const sqlEvents = `SELECT id, to_char(at, 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), channel, actor, kind, note
        FROM case_events WHERE case_id = ${sqlQuote(c.caseId)} ORDER BY at, id`;
      query(sqlEvents, (err, out2) => {
        if (failed) return;
        if (err) { failed = true; return done(err, undefined); }
        c.events = parseRows(out2).map(rowEvent);
        if (--pending === 0) {
          // Lecturas por cuenta (dos últimas) para reading.previous/current.
          let read = casos.length;
          for (const c2 of casos) {
            const sqlRead = `SELECT value, legible FROM readings WHERE account_id = ${sqlQuote(c2.accountId)}
              ORDER BY taken_at DESC LIMIT 2`;
            query(sqlRead, (err3, out3) => {
              if (failed) return;
              if (err3) { failed = true; return done(err3, undefined); }
              const rows = parseRows(out3);
              const current = rows[0] && rows[0][1] === 't' ? Number(rows[0][0]) : null;
              const previous = rows[1] && rows[1][1] === 't' ? Number(rows[1][0]) : 0;
              c2.reading = { previous, current };
              if (--read === 0) done(null, casos);
            });
          }
        }
      });
    }
  });
}

const CHANNELS = ['whatsapp', 'sip', 'web', 'internal'];
const ACTORS = ['customer', 'agent', 'system'];
const KINDS = ['case_opened', 'message', 'system', 'note'];

type NewCaseEvent = { accountId?: string; caseId: string; channel: string; actor: string; kind: string; note: unknown };
type AppendEventResult = { duplicate: true } | { event: CaseEvent | null };

/** POST: agrega un evento validado; SQL con el texto va por STDIN. */
function appendEvent({ accountId, caseId, channel, actor, kind, note }: NewCaseEvent, done: Callback<AppendEventResult>) {
  if (typeof caseId !== 'string' || !/^C-[0-9]{6}-[0-9]{6}$/.test(caseId)) {
    return done(validationError('caseId inválido'), undefined);
  }
  if (!CHANNELS.includes(channel) || !ACTORS.includes(actor) || !KINDS.includes(kind)) {
    return done(validationError('channel/actor/kind inválido'), undefined);
  }
  const text = typeof note === 'string' ? note.trim() : '';
  if (!text || text.length > 1000) return done(validationError('note vacía o > 1000 caracteres'), undefined);

  // Bind ownership in the INSERT and return only the inserted row, never the latest event of a concurrent request.
  const where = `case_id = ${sqlQuote(caseId)}` + (accountId ? ` AND account_id = ${sqlQuote(accountId)}` : '');
  const sql = `WITH inserted AS (INSERT INTO case_events (case_id, channel, actor, kind, note)
    SELECT case_id, ${sqlQuote(channel)}, ${sqlQuote(actor)}, ${sqlQuote(kind)}, ${sqlQuote(text)} FROM cases WHERE ${where}
    RETURNING id, at, channel, actor, kind, note)
    SELECT row_to_json(inserted)::text FROM inserted`;
  queryStdin(sql, (err, out) => {
    if (err) return done(err, undefined);
    if (!out.trim()) return done(notFound(), undefined);
    try { const event = JSON.parse(out.trim()); return done(null, { event: { ...event, id: `db-${event.id}` } }); }
    catch { return done(httpError(500, 'Evento inválido'), undefined); }
  });
}

/** POST /api/cases/:id/request-rereading — nota interna de relectura. */
function requestRereading(caseId: string, done: Callback<{ ok: true }>) {
  if (typeof caseId !== 'string' || !/^C-[0-9]{6}-[0-9]{6}$/.test(caseId)) {
    return done(validationError('caseId inválido'), undefined);
  }
  const note = 'Solicitud de relectura registrada en la demo. El cargo sigue detenido.';
  const sql = `INSERT INTO case_events (case_id, channel, actor, kind, note)
    VALUES (${sqlQuote(caseId)}, 'internal', 'agent', 'note', ${sqlQuote(note)})`;
  queryStdin(sql, (err, _out) => (err ? done(err, undefined) : done(null, { ok: true })));
}

/* ------------------------------ HTTP layer ------------------------------ */

const MIME: Readonly<Record<string, string | undefined>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function sendJson(res: ServerResponse, code: number, payload: unknown) {
  const body = JSON.stringify(payload);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store' });
  res.end(body);
}

function sendError(res: ServerResponse, err: HttpError) {
  const code = err && err.statusCode ? err.statusCode : 500;
  const message = code >= 500 ? 'Error interno' : err.message;
  console.error(`[alcubico] ${code} ${message}`);
  sendJson(res, code, { error: message });
}

function httpError(statusCode: number, message: string): HttpError {
  return Object.assign(new Error(message), { statusCode });
}

function validationError(message: string) { return httpError(400, message); }

function readBody(req: IncomingMessage, done: Callback<unknown>) {
  let size = 0;
  const chunks: Buffer[] = [];
  let finished = false;
  const finish: Callback<unknown> = (...result) => {
    if (finished) return;
    finished = true;
    done(...result);
  };
  req.on('data', (chunk: Buffer) => {
    size += chunk.length;
    if (size > 64 * 1024) { req.destroy(); return finish(tooLargeError(), undefined); }
    chunks.push(chunk);
  });
  req.on('end', () => {
    if (chunks.length === 0) return finish(null, {});
    try { finish(null, JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
    catch { finish(badJsonError(), undefined); }
  });
  req.on('error', (err) => finish(err, undefined));
}

function tooLargeError() { return httpError(413, 'cuerpo > 64 KiB'); }
function badJsonError() { return httpError(400, 'JSON inválido'); }
function notFound() { return httpError(404, 'no encontrado'); }

function serveStatic(req: IncomingMessage, res: ServerResponse, pathname: string) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return sendError(res, notFound());
  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const file = path.normalize(path.join(DIST, relative));
  if (file !== DIST && !file.startsWith(DIST + path.sep)) return sendError(res, notFound());
  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) return sendError(res, notFound());
    const ext = path.extname(file);
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  });
}

const CASE_PATH = /^\/api\/cases\/(C-[0-9]{6}-[0-9]{6})\/(messages|reply|request-rereading)$/;
const ACCOUNT_PATH = /^\/api\/accounts\/(WX-[0-9]{6})$/;

const { authenticate }: typeof import('./auth-gate.mts') = require('./auth-gate.mts');
const omniRoutes = process.env.ALCUBICO_OMNI_ENABLED === '1' ? require('./integrations/omni/routes.cjs').makeOmniRoutes({
  env: process.env, send: sendJson,
  query: (sql: string) => new Promise<string>((resolve,reject) => queryStdin(sql,(err,out)=>err?reject(err):resolve(out))),
  readBody: (req: IncomingMessage) => new Promise<unknown>((resolve,reject)=>readBody(req,(err,data)=>err?reject(err):resolve(data))),
}) : null;
const templateRoutes = process.env.ALCUBICO_TEMPLATES_ENABLED === '1' ? require('./integrations/templates/routes.cjs').makeTemplateRoutes({
  env: process.env, send: sendJson,
  query: (sql: string) => new Promise<string>((resolve,reject)=>queryStdin(sql,(err,out)=>err?reject(err):resolve(out))),
  readBody: (req: IncomingMessage) => new Promise<unknown>((resolve,reject)=>readBody(req,(err,data)=>err?reject(err):resolve(data))),
}) : null;
const emailTracking = require('./integrations/resend/routes.cjs').makeResendRoutes({
  env: process.env, send: sendJson,
  query: (sql: string) => new Promise<string>((resolve,reject)=>queryStdin(sql,(err,out)=>err?reject(err):resolve(out))),
  readBody: (req: IncomingMessage) => new Promise<unknown>((resolve,reject)=>readBody(req,(err,data)=>err?reject(err):resolve(data))),
});
const office = (require('./client-office.mts').makeOffice as typeof import('./client-office.mts').makeOffice)({
  send: sendJson, query: (sql: string) => new Promise<string>((resolve,reject)=>query(sql,(err,out)=>err?reject(err):resolve(out))),
});
const gestion = (require('./admin-gestion.mts').makeGestion as typeof import('./admin-gestion.mts').makeGestion)(
  (sql: string) => new Promise<string>((resolve,reject)=>query(sql,(err,out)=>err?reject(err):resolve(out))),sendJson);
const usersAdmin=(require('./admin-usuarios.mts').makeAdminUsuarios as typeof import('./admin-usuarios.mts').makeAdminUsuarios)({env:process.env,send:sendJson,read:r=>new Promise((resolve,reject)=>readBody(r,(err,b)=>err?reject(err):resolve(b))),accountExists:id=>new Promise((resolve,reject)=>query(`SELECT EXISTS(SELECT 1 FROM public.accounts WHERE account_id=${sqlQuote(id)})`,(err,out)=>err?reject(err):resolve(out.trim()==='t')))});
const metrics=(require('./admin-metricas.mts').makeMetricas as typeof import('./admin-metricas.mts').makeMetricas)((sql:string)=>new Promise<string>((resolve,reject)=>query(sql,(err,out)=>err?reject(err):resolve(out))),sendJson);
const server = http.createServer(async (req, res) => {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url ?? '', `http://${req.headers.host || 'localhost'}`).pathname);
  } catch {
    return sendError(res, badRequestError());
  }

  if (pathname === '/api/health') {
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendError(res, notFound());
    return query('SELECT 1', (err, _out) => (err ? sendError(res, err) : sendJson(res, 200, { ok: true, db: 'up' })));
  }

  if (pathname === '/api/email/resend/webhook' || pathname === '/api/email/accepted') {
    await emailTracking(req,res,pathname); return;
  }
  if (pathname === '/api/templates/zernio/webhook' || pathname === '/api/templates/attempts') {
    if (templateRoutes && await templateRoutes(req,res,pathname)) return;
    return sendJson(res,404,{error:'not_found'});
  }
  if (pathname.startsWith('/api/omni/')) {
    if (omniRoutes && await omniRoutes(req,res,pathname)) return;
    return sendJson(res,404,{error:'not_found'});
  }
  if (!pathname.startsWith('/api/')) return serveStatic(req, res, pathname);
  let principal;
  try { principal = await authenticate(req, res, pathname, sendJson); }
  catch (error) {
    const err = error as HttpError;
    return sendJson(res, err.statusCode || 503, { error: err.statusCode ? err.message : 'Servicio de acceso no disponible' });
  }
  if (!principal) return;
  if(pathname==='/api/admin/usuarios'||pathname.startsWith('/api/admin/usuarios/'))return usersAdmin(req,res,pathname,principal);
  if(pathname==='/api/admin/metricas')return metrics(req,res,principal.role);

  if (pathname.startsWith('/api/admin/capturas/') || pathname === '/api/client-office' || pathname.startsWith('/api/client-office/')) return office(req,res,pathname,principal);
  if (/^\/api\/cases\/C-[0-9]{6}-[0-9]{6}\/email-deliveries$/.test(pathname)) {
    await emailTracking(req,res,pathname,principal); return;
  }
  const gestionPath=/^\/api\/admin\/gestion\/(lecturas|cobranza)$/.exec(pathname);
  if(gestionPath) return gestion(req,res,gestionPath[1],principal.role);
  if (pathname==='/api/admin/whatsapp-inbox' || pathname.startsWith('/api/admin/whatsapp-inbox/')) {
    if(pathname.includes('/replies')){
      const {manualReply}: typeof import('./manual-reply.mts')=require('./manual-reply.mts');
      return manualReply(process.env.ALCUBICO_ZERNIO_INBOX_DB,(r)=>new Promise((resolve,reject)=>readBody(r,(err,b)=>err?reject(err):resolve(b))),sendJson)(req,res,pathname,principal.role).then(handled=>{if(!handled)sendJson(res,404,{error:'not_found'});});
    }
    const { inboxHandler }:typeof import('./whatsapp-inbox.mts')=require('./whatsapp-inbox.mts');
    const account=process.env.OMNI_ZERNIO_ACCOUNT;
    return inboxHandler(process.env.ALCUBICO_ZERNIO_INBOX_DB,sendJson,account ? {account,lookup:async(ids,line)=>{
      const values=Buffer.from(JSON.stringify(ids),'utf8').toString('base64');
      const sql=`SELECT coalesce(json_agg(json_build_object('chat',b.zernio_chat,'caseId',c.case_id,'accountId',c.account_id)),'[]') FROM public.omni_wa_bindings b JOIN public.cases c USING (account_id,case_id) WHERE b.active AND b.zernio_account=${sqlQuote(line)} AND b.zernio_chat IN (SELECT jsonb_array_elements_text(convert_from(decode('${values}','base64'),'UTF8')::jsonb))`;
      return JSON.parse(await new Promise<string>((resolve,reject)=>queryStdin(sql,(err,out)=>err?reject(err):resolve(out))));
    }} : undefined)(req,res,pathname,principal.role);
  }
  const forbidden = () => sendJson(res, 403, { error: 'Acceso no permitido' });
  if (/^\/api\/cases\/C-[0-9]{6}-[0-9]{6}\/template-deliveries$/.test(pathname) && req.method === 'GET') {
    if (principal.role !== 'admin') return forbidden();
    if (templateRoutes && await templateRoutes(req,res,pathname,principal)) return;
    return sendJson(res,200,{enabled:false,deliveries:[]});
  }
  const accountMatch = ACCOUNT_PATH.exec(pathname);
  if (accountMatch && req.method === 'GET') {
    if (principal.role !== 'client' || accountMatch[1] !== principal.accountId) return forbidden();
    return fetchAccount(accountMatch[1], (err, data) => {
      if (err) return sendError(res, err);
      if (!data) return sendError(res, notFound());
      sendJson(res, 200, data);
    });
  }

  if (pathname === '/api/cases' && req.method === 'GET') {
    if (principal.role !== 'admin') return forbidden();
    return fetchCases((err, casos) => (err ? sendError(res, err) : sendJson(res, 200, { cases: casos })));
  }

  const waMatch = /^\/api\/cases\/(C-[0-9]{6}-[0-9]{6})\/whatsapp$/.exec(pathname);
  if (waMatch && req.method === 'GET') {
    if (principal.role !== 'admin') return forbidden();
    if (!omniRoutes) return sendJson(res,200,{messages:[]});
    const sql = `SELECT json_build_object('id', concat('wa:',md5(jsonb_build_array(w.source_account,w.source_chat,w.source_message)::text)),
      'at',w.occurred_at,'channel','whatsapp','kind','message','actor',w.actor,'note',w.body)::text
      FROM public.omni_wa_messages w JOIN public.cases c ON c.case_id=w.case_id AND c.account_id=w.account_id
      WHERE c.case_id=${sqlQuote(waMatch[1])} ORDER BY w.occurred_at DESC,w.source_message LIMIT 60`;
    return query(sql,(err,out)=>{if(err)return sendError(res,err);try{sendJson(res,200,{messages:out.trim()?out.trim().split('\n').map(line=>JSON.parse(line)):[]});}catch{return sendError(res,httpError(500,'Registro de canal inválido'));}});
  }
  const voiceMatch = /^\/api\/cases\/(C-[0-9]{6}-[0-9]{6})\/calls$/.exec(pathname);
  if (voiceMatch && req.method === 'GET') {
    if (principal.role !== 'admin') return forbidden();
    if (process.env.ALCUBICO_SIP_ENABLED !== '1') return sendJson(res, 200, { enabled: false, calls: [] });
    const sql = `SELECT json_build_object('id', concat('voxia:',s.source_call), 'at', s.occurred_at,
      'channel','sip','kind','transcript','turns',s.transcript)::text
      FROM sip_case_calls s JOIN cases c ON c.case_id = s.case_id AND c.account_id = s.account_id
      WHERE c.case_id = ${sqlQuote(voiceMatch[1])} ORDER BY s.occurred_at DESC, s.source_call LIMIT 10`;
    return query(sql, (err, out) => {
      if (err) return sendError(res, err);
      try { sendJson(res, 200, { enabled: true, calls: out.trim() ? out.trim().split('\n').map(line => JSON.parse(line)) : [] }); }
      catch { sendError(res, httpError(500, 'Registro de voz inválido')); }
    });
  }

  const caseMatch = CASE_PATH.exec(pathname);
  if (caseMatch && req.method === 'POST') {
    const [, caseId, action] = caseMatch;
    if (action === 'messages' ? principal.role !== 'client' : principal.role !== 'admin') return forbidden();
    return readBody(req, (err, body) => {
      if (err) return sendError(res, err);
      const note = body !== null && typeof body === 'object' && 'note' in body ? body.note : undefined;
      if (action === 'messages') {
        // Cliente escribe en su reclamo (demo web).
        return appendEvent({ caseId, accountId: principal.accountId!, channel: 'web', actor: 'customer', kind: 'message', note }, (err2, out) => {
          if (err2) return sendError(res, err2);
          if ('duplicate' in out) return sendJson(res, 200, out);
          sendJson(res, 201, out);
        });
      }
      if (action === 'reply') {
        // Operadora responde desde la bandeja (demo web). No es auth real.
        return appendEvent({ caseId, channel: 'web', actor: 'agent', kind: 'message', note }, (err2, out) => {
          if (err2) return sendError(res, err2);
          if ('duplicate' in out) return sendJson(res, 200, out);
          sendJson(res, 201, out);
        });
      }
      return requestRereading(caseId, (err2, out) => (err2 ? sendError(res, err2) : sendJson(res, 201, out)));
    });
  }

  if (pathname.startsWith('/api/')) return sendError(res, notFound());
  return serveStatic(req, res, pathname);
});

function badRequestError() { return httpError(400, 'URL inválida'); }

server.listen(PORT, HOST, () => {
  const bound = server.address();
  console.log(`[alcubico] demo en http://${HOST}:${typeof bound === 'object' && bound ? bound.port : PORT}/ (UI+API)`);
});

process.on('SIGTERM', () => server.close(() => process.exit(0)));
process.on('SIGINT', () => server.close(() => process.exit(0)));
