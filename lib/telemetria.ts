import { timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { calidadesLecturaValida, evaluarConsumo } from './consumo-telemetria.ts';

export const cuentaTelemetria = Object.freeze({
  id: 'WX-000001', numeroCliente: '90571234', medidor: 'al3-meter-01', comuna: 'Santiago',
});

export function esCuentaTelemetria(value: unknown): boolean {
  return typeof value === 'string' && /^(?:WX-000001|000001|01)$/i.test(value.trim());
}

export function consultaDeCuentaTelemetria(text: unknown): boolean {
  return typeof text === 'string' && (
    /^(?:cuenta\s+)?(?:01|uno|cero uno)[.!?]?\s*$/i.test(text.trim()) ||
    /(?<![\w-])(?:WX-000001|000001)(?![\w-])/i.test(text)
  );
}

export type ResumenTelemetria = {
  cuenta: typeof cuentaTelemetria;
  fuente: 'aws-ocr';
  estado: 'con_lectura' | 'en_revision' | 'sin_lecturas';
  lecturaAcumuladaM3: number | null;
  lecturaAcumuladaLitros: number | null;
  consumoObservadoM3: number | null;
  consumoObservadoLitros: number | null;
  diasPeriodo: 30;
  diasConCobertura: number;
  capturasValidas: number;
  capturasEnRevision: number;
  ultimaLectura: { fecha: string; confianza: number | null } | null;
  ultimaCaptura: { fecha: string; estado: 'validada' | 'revision' } | null;
  fotos: Array<{ id: string; fecha: string; estado: 'validada' | 'revision' }>;
  fotosValidadas: Array<{ id: string; fecha: string; estado: 'validada' | 'revision' }>;
  historial: Array<{ fecha: string; litros: number | null; validas: number; revision: number }>;
} & ReturnType<typeof evaluarConsumo>;

type InvocarResumen = () => Promise<unknown>;

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error('resumen_ocr_invalido');
  }
  return value;
}

function litersToM3(value: unknown): number | null {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error('resumen_ocr_invalido');
  }
  return value / 1000;
}

function historialDeConsumo(value: unknown): ResumenTelemetria['historial'] {
  if (!Array.isArray(value)) return [];
  return value.slice(-30).flatMap(raw => {
    const row = object(raw);
    if (!row || typeof row.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.day)
        || typeof row.valid_captures !== 'number' || !Number.isSafeInteger(row.valid_captures)
        || typeof row.review_captures !== 'number' || !Number.isSafeInteger(row.review_captures)
        || row.valid_captures < 0 || row.review_captures < 0) return [];
    const litros = row.coverage === true && typeof row.consumption_liters === 'number'
      && Number.isFinite(row.consumption_liters) && row.consumption_liters >= 0
      ? row.consumption_liters : null;
    return [{ fecha: row.day, litros, validas: row.valid_captures, revision: row.review_captures }];
  }).sort((a, b) => b.fecha.localeCompare(a.fecha));
}

function ultimasCapturas(value: unknown) {
  let ultimaLectura: ResumenTelemetria['ultimaLectura'] = null;
  let ultimaCaptura: ResumenTelemetria['ultimaCaptura'] = null;
  const fotos: ResumenTelemetria['fotos'] = [];
  const fotosValidadas: ResumenTelemetria['fotosValidadas'] = [];
  for (const raw of Array.isArray(value) ? value : []) {
    const row = object(raw);
    if (!row || typeof row.time !== 'string' || !Number.isFinite(Date.parse(row.time))) continue;
    const validada = row.status === 'READING' && calidadesLecturaValida.includes(String(row.quality));
    if (typeof row.capture_id === 'string' && /^[a-f0-9]{32}$/.test(row.capture_id)
        && typeof row.jpeg_bytes === 'number' && row.jpeg_bytes > 0) {
      const foto = { id: row.capture_id, fecha: row.time, estado: validada ? 'validada' as const : 'revision' as const };
      if (fotos.length < 6) fotos.push(foto);
      if (validada && fotosValidadas.length < 6) fotosValidadas.push(foto);
    }
    if (!ultimaCaptura || Date.parse(row.time) > Date.parse(ultimaCaptura.fecha)) {
      ultimaCaptura = { fecha: row.time, estado: validada ? 'validada' : 'revision' };
    }
    if (validada && (!ultimaLectura || Date.parse(row.time) > Date.parse(ultimaLectura.fecha))) {
      const confianza = typeof row.confidence === 'number' && row.confidence >= 0 && row.confidence <= 100
        ? row.confidence : null;
      ultimaLectura = { fecha: row.time, confianza };
    }
  }
  return { ultimaLectura, ultimaCaptura, fotos, fotosValidadas };
}

export function normalizarResumen(rows: unknown): ResumenTelemetria {
  const detalle = object(rows);
  const resumen = detalle ? detalle.resumen : rows;
  const row = Array.isArray(resumen) && resumen.length === 1 ? object(resumen[0]) : null;
  if (row?.data_mode !== 'aws') throw new Error('resumen_ocr_invalido');
  const validas = count(row.valid_captures);
  const revision = count(row.review_captures);
  const cobertura = count(row.covered_days);
  if (cobertura > 30) throw new Error('resumen_ocr_invalido');
  const lecturaM3 = validas > 0 ? litersToM3(row.last_reading_liters) : null;
  const consumoM3 = cobertura > 0 ? litersToM3(row.total_liters) : null;
  return {
    cuenta: cuentaTelemetria,
    fuente: 'aws-ocr',
    estado: validas > 0 ? 'con_lectura' : revision > 0 ? 'en_revision' : 'sin_lecturas',
    lecturaAcumuladaM3: lecturaM3,
    lecturaAcumuladaLitros: lecturaM3 === null ? null : row.last_reading_liters as number,
    consumoObservadoM3: consumoM3,
    consumoObservadoLitros: consumoM3 === null ? null : row.total_liters as number,
    diasPeriodo: 30,
    diasConCobertura: cobertura,
    capturasValidas: validas,
    capturasEnRevision: revision,
    ...ultimasCapturas(detalle?.capturas),
    historial: historialDeConsumo(detalle?.diarias),
    ...evaluarConsumo(cuentaTelemetria.comuna, detalle?.diarias, detalle?.capturas),
  };
}

export function crearTelemetria(invocar: InvocarResumen): (accountId: string) => Promise<ResumenTelemetria | null> {
  return async (accountId) => accountId === cuentaTelemetria.id ? normalizarResumen(await invocar()) : null;
}

function endpointLambda(url: string): URL {
  const endpoint = new URL(url);
  if (endpoint.protocol !== 'https:' || !/^[a-z0-9]+\.lambda-url\.us-east-2\.on\.aws$/.test(endpoint.hostname)
      || endpoint.port || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== '/') {
    throw new Error('url_telemetria_invalida');
  }
  return endpoint;
}

export function crearInvocadorHttps(url: string, token: string, fetchImpl: typeof fetch = fetch, urlFotos = url) {
  const endpoint = endpointLambda(url);
  const endpointFotos = endpointLambda(urlFotos);
  function solicitar(path: string, origen = endpoint) {
    return fetchImpl(new URL(path, origen), { headers: { Authorization: `Bearer ${token}` },
      redirect: 'error', signal: AbortSignal.timeout(6000) });
  }
  async function leer(path: string): Promise<unknown> {
    const response = await solicitar(path);
    if (!response.ok) throw new Error('lector_aws_no_disponible');
    return response.json() as Promise<unknown>;
  }
  const resumen: InvocarResumen = async () => {
    const [resumen, diarias, capturas] = await Promise.all([
      leer('/summary'), leer('/daily').catch(() => null), leer('/captures').catch(() => null),
    ]);
    return { resumen, diarias, capturas };
  };
  return { resumen, foto: async (id: string) => {
    if (!/^[a-f0-9]{32}$/.test(id)) return null;
    const response = await solicitar('/foto/' + id + '.jpg', endpointFotos);
    if (response.status === 404) return null;
    if (!response.ok || response.headers.get('content-type') !== 'image/jpeg') throw new Error('foto_no_disponible');
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > 2 * 1024 * 1024) throw new Error('foto_demasiado_grande');
    return bytes;
  } };
}

function mantenerResumenActualizado(invocar: InvocarResumen): InvocarResumen {
  let actual: { recibido: number; resumen: unknown } | undefined;
  let actualizando: Promise<unknown> | undefined;
  function actualizar(): Promise<unknown> {
    if (actualizando) return actualizando;
    actualizando = invocar().then(resumen => {
      normalizarResumen(resumen);
      actual = { recibido: Date.now(), resumen };
      return resumen;
    }).finally(() => { actualizando = undefined; });
    return actualizando;
  }
  function precargar(): void {
    void actualizar().catch(() => {});
  }
  precargar();
  setInterval(precargar, 20_000).unref();
  return async () => actual && Date.now() - actual.recibido < 90_000 ? actual.resumen : actualizar();
}

export function cargarConfiguracionTelemetria(directory = process.env.CREDENTIALS_DIRECTORY): {
  token: string;
  voxiaTenant?: string;
  consultar: ReturnType<typeof crearTelemetria>;
  foto?: (id: string) => Promise<Buffer | null>;
  fotos?: () => Promise<ResumenTelemetria['fotos']>;
} | null {
  const url = process.env.AL3_TELEMETRIA_AWS_URL;
  if (!directory || !url) return null;
  try {
    const token = readFileSync(join(directory, 'telemetria-token'), 'utf8').trim();
    const upstreamToken = readFileSync(join(directory, 'lector-token'), 'utf8').trim();
    if (token.length < 32 || upstreamToken.length < 32) return null;
    const evidencia = process.env.AL3_EVIDENCE_AWS_URL;
    const lector = crearInvocadorHttps(url, upstreamToken, fetch, evidencia ?? url);
    const copia = evidencia ? undefined : process.env.AL3_EVIDENCE_LOCAL_DIR;
    return {
      token,
      voxiaTenant: process.env.AL3_TELEMETRIA_VOXIA_TENANT,
      consultar: crearTelemetria(mantenerResumenActualizado(lector.resumen)),
      foto: copia ? async id => {
        if (!/^[a-f0-9]{32}$/.test(id)) return null;
        return readFile(join(copia, id + '.jpg')).catch(error => {
          if (error.code === 'ENOENT') return null;
          throw error;
        });
      } : lector.foto,
      fotos: copia ? async () => {
        const manifest: unknown = JSON.parse(await readFile(join(copia, 'fotos.json'), 'utf8'));
        if (!Array.isArray(manifest)) return [];
        return manifest.slice(0, 6).flatMap(value => {
          const row = object(value);
          if (!row || typeof row.id !== 'string' || !/^[a-f0-9]{32}$/.test(row.id)
              || typeof row.fecha !== 'string' || !Number.isFinite(Date.parse(row.fecha))) return [];
          const estado = row.estado === 'validada' ? 'validada' as const : 'revision' as const;
          return [{ id: row.id, fecha: row.fecha, estado }];
        });
      } : undefined,
    };
  } catch {
    return null;
  }
}

export function tokenAutorizado(header: string | undefined, expected: string): boolean {
  if (!header?.startsWith('Bearer ')) return false;
  const actual = Buffer.from(header.slice(7));
  const secret = Buffer.from(expected);
  return actual.length === secret.length && timingSafeEqual(actual, secret);
}
