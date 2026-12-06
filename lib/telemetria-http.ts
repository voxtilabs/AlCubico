import type { IncomingMessage, Server, ServerResponse } from 'node:http';
const { createServer }: typeof import('node:http') = require('node:http');
const { cargarConfiguracionTelemetria, cuentaTelemetria, esCuentaTelemetria, consultaDeCuentaTelemetria,
  tokenAutorizado }: typeof import('./telemetria.ts') = require('./telemetria.ts');

type Configuracion = NonNullable<ReturnType<typeof cargarConfiguracionTelemetria>>;
const puertoPortal = process.env.AL3_PORTAL_AUTH_PORT ?? '5184';
if (!/^\d{1,5}$/.test(puertoPortal) || Number(puertoPortal) < 1 || Number(puertoPortal) > 65535) {
  throw new Error('puerto_portal_invalido');
}
const PORTAL_SESION = `http://127.0.0.1:${puertoPortal}/api/auth/me`;

function responder(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

async function leerConsulta(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    length += chunk.length;
    if (length > 8192) throw new Error('consulta_demasiado_grande');
    chunks.push(chunk);
  }
  const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('consulta_invalida');
  return value as Record<string, unknown>;
}

function vistaDeCuenta(summary: NonNullable<Awaited<ReturnType<Configuracion['consultar']>>>, mostrarHistorial = false) {
  const { cuenta, historial, fotos, fotosValidadas, ...telemetria } = summary;
  return { accountId: cuenta.id, medidor: cuenta.medidor, ...telemetria,
    ...(mostrarHistorial ? { historial, fotos, fotosValidadas, numeroCliente: cuenta.numeroCliente } : {}) };
}

function crearServidorTelemetria(config: Configuracion | null, fetchSesion: typeof fetch = fetch): Server {
  return createServer(async (req, res) => {
    const { pathname: path, searchParams } = new URL(req.url || '/', 'http://localhost');
    if (path === '/api/telemetria/canales') {
      if (req.method !== 'POST') return responder(res, 405, { error: 'method_not_allowed' });
      if (!config) return responder(res, 503, { error: 'telemetria_no_configurada' });
      if (!tokenAutorizado(req.headers.authorization, config.token)) return responder(res, 401, { error: 'unauthorized' });
      let consulta: Record<string, unknown>;
      try {
        consulta = await leerConsulta(req);
      } catch {
        return responder(res, 400, { error: 'consulta_invalida' });
      }
      if (consulta.operation !== 'lookup' || !config.voxiaTenant || consulta.tenant_id !== config.voxiaTenant) {
        return responder(res, 403, { error: 'consulta_no_autorizada' });
      }
      if (!consultaDeCuentaTelemetria(consulta.query)) return responder(res, 200, { estado: 'cuenta_no_vinculada' });
      try {
        const summary = await config.consultar(cuentaTelemetria.id);
        return responder(res, summary ? 200 : 404, summary ? vistaDeCuenta(summary) : { error: 'not_found' });
      } catch {
        return responder(res, 502, { error: 'telemetria_no_disponible' });
      }
    }
    if (req.method !== 'GET') return responder(res, 405, { error: 'method_not_allowed' });
    if (path === '/api/telemetria/estado') {
      return responder(res, 200, { estado: config ? 'configurado' : 'pendiente_configuracion' });
    }
    const foto = /^\/api\/telemetria\/cliente\/foto\/([a-f0-9]{32})\.jpg$/.exec(path);
    if (path === '/api/telemetria/cliente' || foto) {
      if (!req.headers.cookie) return responder(res, 401, { error: 'sesion_requerida' });
      if (!config) return responder(res, 503, { error: 'telemetria_no_configurada' });
      try {
        const sesion = await fetchSesion(PORTAL_SESION, { headers: { Cookie: req.headers.cookie },
          redirect: 'error', signal: AbortSignal.timeout(6500) });
        if (!sesion.ok) return responder(res, [401, 403].includes(sesion.status) ? sesion.status : 502,
          { error: 'sesion_no_verificada' });
        const perfil = await sesion.json() as { role?: unknown; accountId?: unknown } | null;
        if (perfil?.role !== 'client' || perfil.accountId !== cuentaTelemetria.id) {
          return responder(res, 403, { error: 'cuenta_no_vinculada' });
        }
        if (foto) {
          const imagen = await config.foto?.(foto[1]);
          if (!imagen) return responder(res, 404, { error: 'foto_no_encontrada' });
          res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': imagen.length,
            'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
          return res.end(imagen);
        }
        const summary = await config.consultar(cuentaTelemetria.id);
        if (summary && config.fotos) {
          const fotos = await config.fotos().catch(() => []);
          return responder(res, 200, vistaDeCuenta({ ...summary, fotos,
            fotosValidadas: fotos.filter(item => item.estado === 'validada') }, true));
        }
        return responder(res, summary ? 200 : 404, summary ? vistaDeCuenta(summary, true) : { error: 'not_found' });
      } catch {
        return responder(res, 502, { error: 'telemetria_no_disponible' });
      }
    }
    if (path === '/api/ingesta' && esCuentaTelemetria(searchParams.get('accountId'))) {
      if (!config) return responder(res, 503, { error: 'telemetria_no_configurada' });
      try {
        const summary = await config.consultar(cuentaTelemetria.id);
        if (!summary) return responder(res, 404, { error: 'not_found' });
        return responder(res, 200, {
          items: [],
          metricas: { accountId: cuentaTelemetria.id, totalLecturas: summary.capturasValidas, cuentas: 1, ultimaLectura: null },
          telemetria: vistaDeCuenta(summary),
        });
      } catch {
        return responder(res, 502, { error: 'telemetria_no_disponible' });
      }
    }
    if (path !== `/api/telemetria/contexto/${cuentaTelemetria.id}`) return responder(res, 404, { error: 'not_found' });
    if (!config) return responder(res, 503, { error: 'telemetria_no_configurada' });
    if (!tokenAutorizado(req.headers.authorization, config.token)) return responder(res, 401, { error: 'unauthorized' });
    try {
      return responder(res, 200, await config.consultar(cuentaTelemetria.id));
    } catch {
      return responder(res, 502, { error: 'telemetria_no_disponible' });
    }
  });
}

module.exports = { crearServidorTelemetria };

if (require.main === module) {
  const port = Number(process.env.AL3_TELEMETRIA_PORT || 3101);
  crearServidorTelemetria(cargarConfiguracionTelemetria()).listen(port, '127.0.0.1');
}
