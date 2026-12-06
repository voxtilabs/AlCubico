import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';

type Principal = { role: 'admin'; accountId: null } | { role: 'client'; accountId: string };
type Session = { token: string; expires: number };
const sessions = new Map<string, Session>();
const deny = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
function endpoint(value: string | undefined) {
  if (!value) throw deny(503, 'Acceso sin configurar');
  const u = new URL(value);
  if (u.username || u.password || u.search || u.hash || !(u.protocol === 'https:' || (u.protocol === 'http:' && ['127.0.0.1','localhost'].includes(u.hostname)))) throw deny(503, 'Origen no permitido');
  return u;
}
function settings() {
  const direct = process.env.ALCUBICO_GOTRUE_URL;
  const base = direct ? endpoint(direct).href.replace(/\/$/, '') : endpoint(process.env.SUPABASE_URL).href.replace(/\/$/, '') + '/auth/v1';
  const origin = endpoint(process.env.ALCUBICO_PUBLIC_ORIGIN).origin;
  const key = process.env.SUPABASE_ANON_KEY;
  if (!key) throw deny(503, 'Acceso sin configurar');
  const secure = origin.startsWith('https:');
  const scoped = process.env.ALCUBICO_COOKIE_SCOPE === '/demo-alcubico/';
  return { base, origin, key, cookiePath: scoped ? '/demo-alcubico/' : '/', name: secure ? (scoped ? '__Secure-alcubico_demo_sid' : '__Host-alcubico_sid') : 'alcubico_local_sid', secure };
}
type Config = ReturnType<typeof settings>;
async function upstream(c: Config, path: string, init: RequestInit = {}) {
  try {
    return await fetch(c.base + path, { ...init, redirect: 'error', signal: AbortSignal.timeout(6000), headers: { apikey: c.key, 'Content-Type': 'application/json', ...init.headers } });
  } catch { throw deny(503, 'Servicio de identidad no disponible'); }
}
async function identity(c: Config, token: string): Promise<Principal> {
  const r = await upstream(c, '/user', { headers: { Authorization: `Bearer ${token}` } });
  if (!r.ok) throw deny(r.status >= 500 ? 503 : 401, r.status >= 500 ? 'Servicio de identidad no disponible' : 'Sesión no válida');
  const user = await r.json();
  const m = user?.app_metadata?.alcubico;
  if (user?.id && m?.role === 'admin') return { role: 'admin', accountId: null };
  if (user?.id && m?.role === 'client' && typeof m.account_id === 'string' && /^WX-\d{6}$/.test(m.account_id)) return { role: 'client', accountId: m.account_id };
  throw deny(403, 'Tu usuario no tiene acceso asignado a AlCubico');
}
function setCookie(res: ServerResponse, c: Config, value: string, age: number) {
  res.setHeader('Set-Cookie', `${c.name}=${value}; Path=${c.cookiePath}; HttpOnly; SameSite=Strict; Max-Age=${age}${c.secure ? '; Secure' : ''}`);
}
async function credentials(req: IncomingMessage) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw deny(415,'Se requiere JSON');
  const chunks: Buffer[] = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > 8192) throw deny(413,'Solicitud demasiado grande'); chunks.push(chunk); }
  let b; try { b = JSON.parse(Buffer.concat(chunks).toString()); } catch { throw deny(400,'Solicitud inválida'); }
  if (typeof b?.email !== 'string' || !b.email || typeof b.password !== 'string' || !b.password) throw deny(400,'Faltan credenciales');
  return { email:b.email, password:b.password };
}
/** Auth responses return null; only a validated principal can enter the business routes. */
export async function authenticate(req: IncomingMessage, res: ServerResponse, path: string, send: (res: ServerResponse, status: number, data: unknown)=>void): Promise<Principal | null> {
  const c = settings();
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers.origin !== c.origin) throw deny(403,'Origen no permitido');
  const sid = req.headers.cookie?.split(';').map(s=>s.trim()).find(s=>s.startsWith(c.name+'='))?.slice(c.name.length+1) || '';
  if (path === '/api/auth/register' && req.method === 'POST') {
    const { email: rawEmail, password } = await credentials(req);
    const email = rawEmail.trim();
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw deny(400,'Correo inválido');
    if (password.length < 12 || password.length > 128) throw deny(400,'Usa una contraseña de 12 a 128 caracteres');
    const r = await upstream(c, '/signup', { method:'POST', body:JSON.stringify({email,password}) });
    if (!r.ok) {
      const code = (await r.json().catch(()=>({}))).error_code;
      if (r.status === 429) throw deny(429,'Demasiadas solicitudes. Intenta más tarde.');
      if (code === 'weak_password') throw deny(400,'Elige una contraseña más segura');
      if (code !== 'user_already_exists' && code !== 'email_exists') throw deny(503,'No se pudo completar el registro. Intenta más tarde.');
    }
    // A signup never creates a portal session or assigns access to a meter.
    send(res,202,{ok:true}); return null;
  }
  if (path === '/api/auth/login' && req.method === 'POST') {
    const login = await credentials(req);
    const r = await upstream(c, '/token?grant_type=password', { method:'POST', body:JSON.stringify(login) });
    if (!r.ok) throw deny(r.status === 429 ? 429 : r.status >= 500 ? 503 : 401, r.status === 429 ? 'Demasiados intentos' : r.status >= 500 ? 'Servicio de identidad no disponible' : 'Correo o contraseña incorrectos');
    const data = await r.json();
    if (typeof data.access_token !== 'string' || !Number.isFinite(data.expires_in) || data.expires_in < 1) throw deny(503,'Respuesta de identidad inválida');
    const profile = await identity(c, data.access_token);
    for (const [id,s] of sessions) if (s.expires <= Date.now()) sessions.delete(id);
    if (sessions.size >= 4096) throw deny(503,'No hay sesiones disponibles');
    const id = randomBytes(32).toString('hex'); const age = Math.min(3600, Math.floor(data.expires_in));
    sessions.delete(sid); sessions.set(id,{ token:data.access_token, expires:Date.now()+age*1000 }); setCookie(res,c,id,age); send(res,200,profile); return null;
  }
  if (path === '/api/auth/logout' && req.method === 'POST') { sessions.delete(sid); setCookie(res,c,'',0); send(res,200,{ok:true}); return null; }
  const s = sessions.get(sid);
  if (!s || s.expires <= Date.now()) { sessions.delete(sid); throw deny(401,'Inicia sesión'); }
  const profile = await identity(c,s.token);
  if (path === '/api/auth/me' && req.method === 'GET') { send(res,200,profile); return null; }
  return profile;
}
