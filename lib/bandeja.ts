'use strict';


/**
 * WaterX — bandeja del operador: entrantes WhatsApp (Zernio) / SIP sobre el
 * MISMO caso, y salidas con outbox reintentable.
 *
 * Decisión de migración a TypeScript (rama ts-b-bandeja):
 * - Se mantiene `module.exports` y `require` (CommonJS) para no romper a los
 *   otros módulos de `lib/` (caso, ingesta, validate, cargo, ...) que aún son
 *   `.js` y a los agentes que los migran en paralelo. Node 24 ejecuta `.ts`
 *   nativamente (type-stripping), así que los tipos no agregan runtime.
 * - La firma exportada NO cambia (`crearBandeja`, `adaptadorZernio`,
 *   `MAX_ATTEMPTS`, `backoffMinutos`).
 * - Import de `./canales.ts` (mi propio archivo ya migrado). `./caso.js` se
 *   deja EXACTAMENTE como estaba: ese archivo lo migra otro agente en su rama.
 * - Solo `export type` (se borra en runtime); las funciones y los `require`
 *   siguen siendo CommonJS clásico.
 * - NADA de `enum`: uniones de strings.
 *
 * Módulo puro, sin dependencias (solo node:crypto para los IDs).
 *
 * Reutiliza:
 * - lib/caso.js: un caso por (accountId, subject normalizado); canal ≠ caso.
 * - lib/canales.ts: normalizadores a evento canónico + dedupe por eventId.
 * - lib/ingesta.js (patrón de IDs): 'S-' + YYYYMM + 6 dígitos (sha256 % 1e6).
 *
 * Todo determinista y en memoria (demo): no hay random ni IO externa salvo
 * el `envio` (p.ej. adaptadorZernio) que se inyecta por dependencia.
 *
 * Nota de diseño: `entrante` agrega un evento `message_in` con el `at` del
 * payload. `caso.js` solo expone `agregarNota` (kind fijo `note_added`, `at`
 * = ahora, y exige `verificado`, que no aplica a mensajes del cliente), así
 * que el evento se agrega directo al array `events` del caso vivo que
 * devuelve `abrir()` — mismo objeto que mutan `agregarNota`/`bloquearCargo`.
 */

const crypto = require('crypto');

const { crearCasos } = require('./caso.ts');
const { normalizarWhatsApp, normalizarSIP, crearDedupe } = require('./canales.ts');

import type { EventoCanal } from './canales.ts';

const SEPARADOR = '\u0000';

// Outbox: número máximo de intentos antes de dar una salida por agotada.
// Backoff exponencial acotado (min(2^(intento-1), 60) minutos), determinista:
// no usa Math.random (patrón reciclado de IAxTi).
const MAX_ATTEMPTS = 6;
const BACKOFF_MAX_MINUTOS = 60;

/** Evento de un caso (forma `Event` del contrato openapi). `kind` es string
 *  libre a propósito: caso.js agrega kinds como `case_opened`/`note_added`. */
export type EventoCaso = {
  at: string | number;
  channel?: string;
  actor?: string;
  kind: string;
  note?: string;
};

/** Caso tal como lo expone lib/caso.js (`obtener`/`listar`). */
export type Caso = {
  caseId: string;
  accountId: string;
  subject: string;
  status: string;
  billingBlocked: boolean;
  events: EventoCaso[];
};

/** Estado del ciclo de vida de una salida de outbox. */
export type EstadoSalida = 'pendiente' | 'enviado' | 'fallido' | 'agotado';

/** Salida de la bandeja (respuesta encolada hacia el cliente). */
export type Salida = {
  salidaId: string;
  casoId: string;
  canal: string | undefined;
  conversationId: string | null;
  texto: string;
  estado: EstadoSalida;
  at: string;
  intentos: number;
  proximoIntento: number | null;
  proveedorMensajeId: string | null;
  error: string | null;
};

/** Mensaje que recibe la función `envio` inyectada. */
export type MensajeEnvio = { texto: string; conversationId?: string };

/** Respuesta esperada de la función `envio` inyectada. */
export type RespuestaEnvio = { proveedorMensajeId?: unknown };

/** Resultado de `responder`. */
export type ResultadoResponder = {
  casoId: string;
  salidaId: string;
  estado: EstadoSalida;
};

/** Resultado de `entrante`: o inválido, o duplicado, o el caso abierto. */
export type ResultadoEntrante =
  | { invalido: true }
  | { duplicado: true }
  | { duplicado: false; casoId: string; eventoId: string; texto: string };

/** Fila de `listar()`. */
export type ItemBandeja = {
  casoId: string;
  accountId: string;
  subject: string;
  status: string;
  ultimoEvento: EventoCaso | null;
  salidas: Salida[];
  canales: string[];
};

/** Detalle de `detalle()`. */
export type DetalleCaso = {
  casoId: string;
  accountId: string;
  subject: string;
  status: string;
  billingBlocked: boolean;
  events: EventoCaso[];
  salidas: Salida[];
};

/** Filtro de `listar()`. */
export type FiltroBandeja = { canal?: string; estado?: string };

/** Conteos de `metricas()`. */
export type Metricas = {
  casos: number;
  abiertos: number;
  porCanal: { whatsapp: number; sip: number };
  salidasPendientes: number;
  salidasEnviadas: number;
  salidasAgotadas: number;
};

/** Resultado de `enviarPendientes()`. */
export type ResultadoEnviarPendientes = { enviados: number; fallidos: number; pendientes: number };

/** Resultado de `reintentarAgotadas()`. */
export type ResultadoReintentar = { reactivadas: number; enviados: number; fallidos: number };

/** Store de casos mínimo que consume `crearBandeja`. */
export type DepsCasos = {
  abrir(payload: { accountId: string; subject: string; canal: string; actor: string }): Caso;
  agregarNota(caseId: string, nota: { canal?: string; actor?: string; nota?: string; verificado?: boolean }): { agregado: boolean };
  obtener(caseId: string): Caso | null;
  listar(accountId: string): Caso[];
};

/** Dependencias inyectables de `crearBandeja`. */
export type DepsBandeja = {
  casos?: DepsCasos;
  envio?: ((mensaje: MensajeEnvio) => Promise<RespuestaEnvio> | RespuestaEnvio) | null;
};

/** Bandeja creada por `crearBandeja`. */
export type Bandeja = {
  entrante(payloadCrudo: unknown): ResultadoEntrante;
  responder(
    casoId: string,
    opts?: { texto?: string; canal?: string; actor?: string; verificado?: boolean }
  ): Promise<ResultadoResponder>;
  enviarPendientes(): Promise<ResultadoEnviarPendientes>;
  reintentarAgotadas(): Promise<ResultadoReintentar>;
  listar(filtro?: unknown): ItemBandeja[];
  detalle(casoId: string): DetalleCaso | null;
  metricas(): Metricas;
};

function backoffMinutos(intento: unknown): number {
  const n = Number.isFinite(intento) && (intento as number) > 0 ? Math.floor(intento as number) : 1;
  return Math.min(Math.pow(2, n - 1), BACKOFF_MAX_MINUTOS);
}

function sha256(texto: unknown): string {
  return crypto.createHash('sha256').update(String(texto), 'utf8').digest('hex');
}

function claveSalida(casoId: string, texto: string, atIso: string, seq: number): string {
  return String(casoId) + SEPARADOR + String(texto) + SEPARADOR + String(atIso) + SEPARADOR + String(seq);
}

/**
 * salidaId: 'S-' + YYYYMM (UTC de la encolada) + 6 dígitos del hash.
 * `seq` es un contador monotonico por instancia: dos respuestas distintas con
 * el mismo texto en el mismo milisegundo NO colisionan (bug corregido: antes
 * la clave solo dependia de casoId+texto+at, asi que la segunda se perdia).
 */
function salidaIdDe(casoId: string, texto: string, atIso: string, seq: number): string {
  const yyyymm = atIso.slice(0, 7).replace('-', '');
  const digits = parseInt(sha256(claveSalida(casoId, texto, atIso, seq)).slice(0, 12), 16) % 1e6;
  return 'S-' + yyyymm + '-' + String(digits).padStart(6, '0');
}

function esObjeto(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function esTexto(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

function crearBandeja(deps?: DepsBandeja): Bandeja {
  const d = deps || {};
  const casos = d.casos || crearCasos();
  const envio = typeof d.envio === 'function' ? d.envio : null;

  const dedupe = crearDedupe();
  const outbox = new Map<string, Salida>(); // salidaId -> salida
  const ordenSalidas: string[] = []; // salidaIds en orden de encolado
  const accountIds = new Set<string>(); // cuentas vistas por entrante()
  const hilos = new Map<string, string>(); // casoId + SEP + canal -> hilo del cliente
  let seqSalida = 0; // contador monotonico: evita colision de salidaId en el mismo ms

  function salidasDe(casoId: string): Salida[] {
    return ordenSalidas
      .map((id) => outbox.get(id))
      .filter((s): s is Salida => s !== undefined && s.casoId === casoId);
  }

  function hiloDe(casoId: string, canal: string | undefined): string | null {
    return hilos.get(String(casoId) + SEPARADOR + String(canal)) || null;
  }

  function entrante(payloadCrudo: unknown): ResultadoEntrante {
    if (!esObjeto(payloadCrudo)) return { invalido: true };

    const ev: EventoCanal | null = normalizarWhatsApp(payloadCrudo) || normalizarSIP(payloadCrudo);
    if (!ev) return { invalido: true };

    // Idempotencia por eventId ANTES de tocar el caso (patrón de ingesta).
    if (dedupe.visto(ev.eventId)) return { duplicado: true };

    // Subject del reclamo entrante: tema del payload, o 'Consulta'.
    const subject = esTexto(payloadCrudo.tema) ? payloadCrudo.tema : 'Consulta';

    // WhatsApp y SIP del mismo número/tema caen en el MISMO caso:
    // caso.abrir() unifica por (accountId, subject normalizado).
    const caso = casos.abrir({
      accountId: ev.from,
      subject: subject,
      canal: ev.canal,
      actor: 'customer'
    });
    accountIds.add(String(ev.from));
    hilos.set(String(caso.caseId) + SEPARADOR + ev.canal, ev.hilo);

    // Evento message_in con canal, actor customer, texto (en `note`, forma
    // Event del contrato) y `at` del payload. Ver nota de diseño arriba.
    caso.events.push({
      at: ev.at,
      channel: ev.canal,
      actor: 'customer',
      kind: 'message_in',
      note: ev.texto
    });

    return {
      duplicado: false,
      casoId: caso.caseId,
      eventoId: ev.eventId,
      texto: ev.texto
    };
  }

  function encolarSalida(
    casoId: string,
    texto: string,
    canal: string | undefined,
    atIso: string,
    conversationId: string | null
  ): Salida {
    seqSalida += 1;
    const salidaId = salidaIdDe(casoId, texto, atIso, seqSalida);
    if (!outbox.has(salidaId)) {
      outbox.set(salidaId, {
        salidaId: salidaId,
        casoId: casoId,
        canal: canal,
        conversationId: conversationId,
        texto: texto,
        estado: 'pendiente',
        at: atIso,
        intentos: 0,
        proximoIntento: 1,
        proveedorMensajeId: null,
        error: null
      });
      ordenSalidas.push(salidaId);
    }
    return outbox.get(salidaId)!;
  }

  /** Número del intento que correspondería a la próxima entrega (contador),
   *  o null si la salida ya terminó (enviado/agotado). */
  function proximoIntentoDe(salida: Salida): number | null {
    if (salida.estado === 'enviado' || salida.estado === 'agotado') return null;
    return salida.intentos + 1;
  }

  /** Marca un fallo. Si se agotaron los intentos, pasa a 'agotado' (no se
   *  reintenta más salvo reactivación explícita). */
  function marcarFallo(salida: Salida, motivo: string): false {
    salida.error = motivo;
    if (salida.intentos >= MAX_ATTEMPTS) {
      salida.estado = 'agotado';
    } else {
      salida.estado = 'fallido';
    }
    salida.proximoIntento = proximoIntentoDe(salida);
    return false;
  }

  function intentarEnvio(salida: Salida): Promise<boolean> {
    salida.intentos += 1;
    return Promise.resolve()
      .then(() => envio!({ texto: salida.texto, conversationId: salida.conversationId || undefined }))
      .then((res) => {
        if (!esObjeto(res) || !esTexto(res.proveedorMensajeId)) {
          // "resolved con error": respuesta sin proveedorMensajeId.
          return marcarFallo(salida, 'respuesta de envio sin proveedorMensajeId');
        }
        salida.estado = 'enviado';
        salida.proveedorMensajeId = res.proveedorMensajeId;
        salida.error = null;
        salida.proximoIntento = proximoIntentoDe(salida);
        return true;
      })
      .catch((err) => {
        // Sin perder el mensaje: queda reintentable en 'fallido' (o 'agotado'
        // si ya se consumieron MAX_ATTEMPTS).
        return marcarFallo(salida, err && err.message ? err.message : String(err));
      });
  }

  async function responder(
    casoId: string,
    { texto, canal, actor, verificado }: { texto?: string; canal?: string; actor?: string; verificado?: boolean } = {}
  ): Promise<ResultadoResponder> {
    // Si el caso no existe o no está verificado, propaga el error (.code)
    // como rechazo de la promesa.
    casos.agregarNota(casoId, { canal, actor, nota: texto, verificado });

    const atIso = new Date().toISOString();
    const salida = encolarSalida(casoId, texto as string, canal, atIso, hiloDe(casoId, canal));

    if (envio) {
      await intentarEnvio(salida);
    }

    return { casoId: casoId, salidaId: salida.salidaId, estado: salida.estado };
  }

  async function enviarPendientes(): Promise<ResultadoEnviarPendientes> {
    // 'agotado' NO se reintenta: superó MAX_ATTEMPTS. Solo se reactiva con
    // reintentarAgotadas().
    const reintentables = ordenSalidas
      .map((id) => outbox.get(id))
      .filter((s): s is Salida => s !== undefined && (s.estado === 'pendiente' || s.estado === 'fallido'));

    if (!envio || reintentables.length === 0) {
      return { enviados: 0, fallidos: 0, pendientes: reintentables.length };
    }

    // Una salida ya 'enviado' no entra: idempotente.
    const resultados = await Promise.all(reintentables.map((s) => intentarEnvio(s)));
    let enviados = 0;
    for (const ok of resultados) {
      if (ok) enviados += 1;
    }
    return { enviados: enviados, fallidos: resultados.length - enviados, pendientes: 0 };
  }

  /**
   * Reactiva las salidas 'agotado' (reset del contador de intentos) y, si hay
   * envio, intenta entregarlas una vez. Devuelve cuántas se reactivaron.
   * Es el único camino para volver a intentar una salida agotada.
   */
  async function reintentarAgotadas(): Promise<ResultadoReintentar> {
    const agotadas = ordenSalidas
      .map((id) => outbox.get(id))
      .filter((s): s is Salida => s !== undefined && s.estado === 'agotado');

    for (const s of agotadas) {
      s.estado = 'pendiente';
      s.intentos = 0;
      s.proximoIntento = 1;
      s.error = null;
    }

    let enviados = 0;
    let fallidos = 0;
    if (envio && agotadas.length > 0) {
      const resultados = await Promise.all(agotadas.map((s) => intentarEnvio(s)));
      for (const ok of resultados) {
        if (ok) enviados += 1;
        else fallidos += 1;
      }
    }

    return { reactivadas: agotadas.length, enviados: enviados, fallidos: fallidos };
  }

  function casosVisibles(): Caso[] {
    const vistos = new Set<string>();
    const lista: Caso[] = [];
    for (const accountId of accountIds) {
      for (const caso of casos.listar(accountId)) {
        if (vistos.has(caso.caseId)) continue;
        vistos.add(caso.caseId);
        lista.push(caso);
      }
    }
    return lista;
  }

  /** Canales con actividad del caso (eventos + salidas). */
  function canalesDe(caso: Caso): Set<string | undefined> {
    const canales = new Set<string | undefined>();
    for (const e of caso.events) canales.add(e.channel);
    for (const s of salidasDe(caso.caseId)) canales.add(s.canal);
    canales.delete(undefined);
    canales.delete(null as unknown as undefined);
    return canales;
  }

  function listar(filtro?: unknown): ItemBandeja[] {
    const f = esObjeto(filtro) ? filtro : {};
    const porCanal = f.canal !== undefined ? (f.canal as string) : null;
    const porEstado = f.estado !== undefined ? (f.estado as string) : null;

    return casosVisibles()
      .map((caso) => {
        const ultimo = caso.events[caso.events.length - 1] || null;
        return {
          casoId: caso.caseId,
          accountId: caso.accountId,
          subject: caso.subject,
          status: caso.status,
          ultimoEvento: ultimo,
          salidas: salidasDe(caso.caseId),
          canales: Array.from(canalesDe(caso)) as string[]
        };
      })
      .filter((item) => {
        if (porCanal !== null && !item.canales.includes(porCanal)) return false;
        if (porEstado !== null && item.status !== porEstado) return false;
        return true;
      })
      .sort((a, b) => {
        const atA = a.ultimoEvento ? String(a.ultimoEvento.at) : '';
        const atB = b.ultimoEvento ? String(b.ultimoEvento.at) : '';
        if (atA < atB) return 1; // último evento descendente (más reciente arriba)
        if (atA > atB) return -1;
        return 0;
      });
  }

  function detalle(casoId: string): DetalleCaso | null {
    const caso = casos.obtener(casoId);
    if (!caso) return null;
    return {
      casoId: caso.caseId,
      accountId: caso.accountId,
      subject: caso.subject,
      status: caso.status,
      billingBlocked: caso.billingBlocked,
      events: caso.events,
      salidas: salidasDe(casoId)
    };
  }

  function metricas(): Metricas {
    const lista = listar();
    let abiertos = 0;
    let whatsapp = 0;
    let sip = 0;
    for (const item of lista) {
      if (item.status === 'open') abiertos += 1;
      if (item.canales.includes('whatsapp')) whatsapp += 1;
      if (item.canales.includes('sip')) sip += 1;
    }

    let salidasPendientes = 0;
    let salidasEnviadas = 0;
    let salidasAgotadas = 0;
    for (const id of ordenSalidas) {
      const s = outbox.get(id)!;
      if (s.estado === 'enviado') salidasEnviadas += 1;
      else if (s.estado === 'agotado') salidasAgotadas += 1;
      else salidasPendientes += 1;
    }

    return {
      casos: lista.length,
      abiertos: abiertos,
      porCanal: { whatsapp: whatsapp, sip: sip },
      salidasPendientes: salidasPendientes,
      salidasEnviadas: salidasEnviadas,
      salidasAgotadas: salidasAgotadas
    };
  }

  return {
    entrante,
    responder,
    enviarPendientes,
    reintentarAgotadas,
    listar,
    detalle,
    metricas
  };
}

/** Opciones del adaptador Zernio. */
export type OpcionesZernio = {
  apiKey?: string;
  baseUrl?: string;
  conversationId?: string;
  fetchImpl?: typeof fetch;
};

/** Error de dominio con `code` (y `status` opcional). */
export type ErrorConCodigo = Error & { code?: string; status?: number };

/**
 * Adaptador Zernio → función `enviar({texto, conversationId})` async.
 *
 * POST {baseUrl}/inbox/conversations/{conversationId}/messages
 * Authorization: Bearer <apiKey> · body JSON {message:{text}}.
 * La apiKey NUNCA se hardcodea: viene por opción. Sin variables globales.
 * Si la respuesta no es 2xx lanza Error con .code='zernio_error' y .status.
 */
function adaptadorZernio(opciones: OpcionesZernio | undefined): (mensaje?: MensajeEnvio) => Promise<RespuestaEnvio> {
  const o = opciones || {};
  const apiKey = o.apiKey;
  const baseUrl = o.baseUrl || 'https://zernio.com/api/v1';
  const conversationIdPorDefecto = o.conversationId;
  const fetchImpl = o.fetchImpl || (typeof fetch === 'function' ? fetch : null);

  if (!esTexto(apiKey)) {
    const err = new Error('adaptadorZernio: apiKey es obligatoria') as ErrorConCodigo;
    err.code = 'invalido';
    throw err;
  }
  if (!fetchImpl) {
    const err = new Error('adaptadorZernio: no hay fetch disponible') as ErrorConCodigo;
    err.code = 'invalido';
    throw err;
  }

  return async function enviar({ texto, conversationId }: MensajeEnvio = {} as MensajeEnvio): Promise<RespuestaEnvio> {
    const hilo = conversationId !== undefined ? conversationId : conversationIdPorDefecto;
    if (!esTexto(texto)) {
      const err = new Error('zernio: texto obligatorio') as ErrorConCodigo;
      err.code = 'invalido';
      throw err;
    }
    if (!esTexto(hilo)) {
      const err = new Error('zernio: conversationId obligatorio') as ErrorConCodigo;
      err.code = 'invalido';
      throw err;
    }

    const url = baseUrl + '/inbox/conversations/' + encodeURIComponent(hilo) + '/messages';
    let res;
    try {
      res = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'Authorization': 'Bearer ' + apiKey,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ message: { text: texto } })
      });
    } catch (e) {
      const err = new Error('zernio_error: fallo de red (' + (e && (e as Error).message ? (e as Error).message : String(e)) + ')') as ErrorConCodigo;
      err.code = 'zernio_error';
      err.status = undefined;
      throw err;
    }

    if (!res || !res.ok) {
      const status = res ? res.status : undefined;
      const err = new Error('zernio_error: HTTP ' + status) as ErrorConCodigo;
      err.code = 'zernio_error';
      err.status = status;
      throw err;
    }

    let cuerpo: Record<string, unknown> = {};
    if (typeof res.json === 'function') {
      cuerpo = (await res.json()) as Record<string, unknown>;
    }
    let id: unknown;
    if (cuerpo && cuerpo.id !== undefined && cuerpo.id !== null) {
      id = cuerpo.id;
    } else if (cuerpo && cuerpo.message && (cuerpo.message as Record<string, unknown>).id !== undefined) {
      id = (cuerpo.message as Record<string, unknown>).id;
    }
    return { proveedorMensajeId: id !== undefined && id !== null ? String(id) : undefined };
  };
}

module.exports = { crearBandeja, adaptadorZernio, MAX_ATTEMPTS, backoffMinutos };
