'use strict';

/**
 * AL3 (WaterX) — Servidor HTTP/Webhook nativo en Node 24 (sin dependencias).
 * Correlaciona eventos omnicanal WhatsApp (Zernio), Voz SIP (VoxIA 2) e
 * ingesta de medidores (ESP32-CAM) sobre la misma bandeja y caso compartido.
 */

const http = require('http');
const { URL } = require('url');

const { crearCasos } = require('./caso.ts');
const { crearBandeja } = require('./bandeja.ts');
const { crearIngesta } = require('./ingesta.ts');

import type { IncomingMessage, ServerResponse, Server } from 'http';
import type { Bandeja } from './bandeja.ts';

export type OpcionesServidor = {
  port?: number;
  host?: string;
  bandeja?: Bandeja;
  casos?: ReturnType<typeof crearCasos>;
  ingesta?: ReturnType<typeof crearIngesta>;
};

const MAX_BODY_BYTES = 1024 * 1024;

function responderJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload)
  });
  res.end(payload);
}

function leerJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        const err = new Error('payload_too_large') as Error & { status?: number };
        err.status = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          const err = new Error('invalid_json_object') as Error & { status?: number };
          err.status = 400;
          reject(err);
          return;
        }
        resolve(parsed as Record<string, unknown>);
      } catch {
        const err = new Error('invalid_json') as Error & { status?: number };
        err.status = 400;
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function crearServidor(opts: OpcionesServidor = {}): {
  server: Server;
  bandeja: Bandeja;
  casos: ReturnType<typeof crearCasos>;
  ingesta: ReturnType<typeof crearIngesta>;
} {
  const casos = opts.casos || crearCasos();
  const bandeja = opts.bandeja || crearBandeja({ casos });
  const ingesta = opts.ingesta || crearIngesta();

  const server = http.createServer(async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const method = req.method || 'GET';
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const path = url.pathname;

      if (method === 'GET' && path === '/health') {
        return responderJson(res, 200, {
          status: 'ok',
          service: 'al3-waterx',
          metricas: bandeja.metricas()
        });
      }

      if (method === 'GET' && path === '/api/bandeja') {
        const canal = url.searchParams.get('canal') || undefined;
        const estado = url.searchParams.get('estado') || undefined;
        const items = bandeja.listar({ canal, estado });
        return responderJson(res, 200, { items, metricas: bandeja.metricas() });
      }

      if (method === 'GET' && path.startsWith('/api/casos/')) {
        const caseId = decodeURIComponent(path.slice('/api/casos/'.length));
        if (!caseId) return responderJson(res, 400, { error: 'caseId_required' });
        const detalle = bandeja.detalle(caseId);
        if (!detalle) return responderJson(res, 404, { error: 'not_found' });
        return responderJson(res, 200, detalle);
      }

      if (method === 'POST' && path.startsWith('/api/casos/') && path.endsWith('/responder')) {
        const rawId = path.slice('/api/casos/'.length, -'/responder'.length);
        const caseId = decodeURIComponent(rawId);
        const body = await leerJson(req);
        const resultado = await bandeja.responder(caseId, {
          texto: typeof body.texto === 'string' ? body.texto : undefined,
          canal: typeof body.canal === 'string' ? body.canal : undefined,
          actor: typeof body.actor === 'string' ? body.actor : 'operador',
          verificado: body.verificado === true
        });
        return responderJson(res, 200, resultado);
      }

      if (method === 'POST' && path === '/api/whatsapp/webhook') {
        const body = await leerJson(req);
        const resEntrante = bandeja.entrante(body);
        if ('invalido' in resEntrante) {
          return responderJson(res, 400, { error: 'invalid_whatsapp_payload' });
        }
        return responderJson(res, resEntrante.duplicado ? 200 : 201, resEntrante);
      }

      if (method === 'POST' && path === '/api/sip/event') {
        const body = await leerJson(req);
        const payload = body.type ? body : { ...body, type: 'call', direction: body.direction || 'inbound' };
        const resEntrante = bandeja.entrante(payload);
        if ('invalido' in resEntrante) {
          return responderJson(res, 400, { error: 'invalid_sip_payload' });
        }
        return responderJson(res, resEntrante.duplicado ? 200 : 201, resEntrante);
      }

      if (method === 'GET' && path === '/api/ingesta') {
        const accountId = url.searchParams.get('accountId') || undefined;
        const items = ingesta.listar(accountId);
        return responderJson(res, 200, {
          items,
          metricas: ingesta.resumen(accountId)
        });
      }

      if (method === 'POST' && path === '/api/ingesta') {
        const body = await leerJson(req);
        const resIngesta = ingesta.registrar(body);
        return responderJson(res, resIngesta.creado ? 201 : 200, resIngesta);
      }

      return responderJson(res, 404, { error: 'not_found' });
    } catch (err) {
      const e = err as Error & { status?: number; code?: string };
      const status = e.status || (e.code === 'no_existe' ? 404 : e.code === 'invalido' ? 400 : 500);
      return responderJson(res, status, { error: e.message || 'internal_error' });
    }
  });

  return { server, bandeja, casos, ingesta };
}

if (require.main === module) {
  const port = Number(process.env.AL3_PORT || process.env.PORT || 3100);
  const host = process.env.AL3_HOST || '127.0.0.1';
  const { server } = crearServidor({ port, host });
  server.listen(port, host, () => {
    process.stdout.write(`AL3 WaterX server listening on http://${host}:${port}\n`);
  });
}

module.exports = { crearServidor };
