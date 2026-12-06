// Muestras de interfaz independientes de los fixtures de pruebas del dominio.
// La API (/api/*) es la fuente persistente (PostgreSQL demo); estos datos
// locales son el estado de arranque inmediato hasta que llega la respuesta.
export type Channel = 'whatsapp' | 'sip' | 'web' | 'internal';
export type ReadingState = 'validada' | 'revision';

export type Reading = {
  readingId: string;
  takenAt: string;
  value: number;
  unit: 'm3';
  legible: boolean;
};

type CaseEvent = {
  id: string;
  at: string;
  channel: Channel;
  actor: 'customer' | 'agent' | 'system';
  kind: 'case_opened' | 'message' | 'system' | 'note';
  note: string;
};

export type SipTranscript = {
  id: string;
  at: string;
  channel: 'sip';
  kind: 'transcript';
  turns: { speaker: 'customer' | 'agent'; offsetSeconds: number; text: string }[];
};

export type ClaimEvent = CaseEvent | SipTranscript;
export type NewClaimEvent = Omit<CaseEvent, 'id' | 'at'>;

export type CaseItem = {
  lastContact?: {at:string; channel:'whatsapp'|'sip'; note:string};
  caseId: string;
  accountId: string;
  address: string;
  subject: string;
  status: 'open' | 'in_progress' | 'resolved';
  billingBlocked: boolean;
  readingState: ReadingState;
  reading: { previous: number; current: number | null };
  events: ClaimEvent[];
};

export type AccountPayload = {
  account: { accountId: string; name: string; address: string; meter: string; tariff: string };
  readings: Reading[];
  case: CaseItem | null;
};

/** La cuenta del cliente del portal: una sola, la suya. */
export const cliente = {
  accountId: 'WX-000002',
  name: 'Nombre Sintético Dos',
  address: 'Calle Falsa 456',
  meter: 'MED-0002',
  tariff: 'Residencial',
} as const;

/** Historial de lecturas de la cuenta del cliente (V2, V4). */
export const lecturasCliente: Reading[] = [
  { readingId: 'R-202611-000004', takenAt: '2026-10-01T10:00:00.000Z', value: 112, unit: 'm3', legible: true },
  { readingId: 'R-202611-000005', takenAt: '2026-11-01T10:00:00.000Z', value: 120, unit: 'm3', legible: true },
  { readingId: 'R-202612-000005', takenAt: '2026-12-01T10:00:00.000Z', value: 0, unit: 'm3', legible: false },
];

export const initialCases: CaseItem[] = [
  {
    caseId: 'C-202612-000001',
    accountId: 'WX-000002',
    address: 'Calle Falsa 456',
    subject: 'Lectura ilegible',
    status: 'open',
    billingBlocked: true,
    readingState: 'revision',
    reading: { previous: 120, current: null },
    events: [
      { id: 'e1', at: '2026-12-02T11:00:00.000Z', channel: 'internal', actor: 'system', kind: 'system', note: 'Lectura automática propuesta: 128 m³. Evidencia con reflejo sobre el último dígito. Cargo detenido hasta revisión.' },
      { id: 'e2', at: '2026-12-02T11:01:00.000Z', channel: 'whatsapp', actor: 'customer', kind: 'case_opened', note: 'Hola, no entiendo la lectura de este mes. La foto que me sale está borrosa.' },
      { id: 'e3', at: '2026-12-02T11:05:00.000Z', channel: 'sip', actor: 'agent', kind: 'note', note: 'Se confirma ilegible y se bloquea el cargo. Relectura agendada para el 9 de diciembre.' },
    ],
  },
  {
    caseId: 'C-202612-000004',
    accountId: 'WX-000009',
    address: 'Pasaje Los Aromos 182',
    subject: 'Consumo inusual',
    status: 'in_progress',
    billingBlocked: false,
    readingState: 'validada',
    reading: { previous: 480, current: 520 },
    events: [
      { id: 'e4', at: '2026-12-01T09:11:00.000Z', channel: 'internal', actor: 'system', kind: 'system', note: 'Lectura validada con evidencia. Consumo mayor que en el ciclo anterior.' },
      { id: 'e5', at: '2026-12-01T09:18:00.000Z', channel: 'sip', actor: 'agent', kind: 'message', note: 'Se explicó que el salto está marcado para inspección. No se emitió una conclusión de fuga.' },
    ],
  },
  {
    caseId: 'C-202612-000006',
    accountId: 'WX-000014',
    address: 'Av. Las Flores 910',
    subject: 'Consulta de lectura',
    status: 'resolved',
    billingBlocked: false,
    readingState: 'validada',
    reading: { previous: 120, current: 128 },
    events: [
      { id: 'e6', at: '2026-11-28T15:02:00.000Z', channel: 'web', actor: 'customer', kind: 'case_opened', note: '¿Qué significa la lectura del mes?' },
      { id: 'e7', at: '2026-11-28T15:40:00.000Z', channel: 'internal', actor: 'system', kind: 'system', note: 'Respuesta enviada con índices, período y vínculo a evidencia.' },
    ],
  },
  {
    caseId: 'C-202612-000008',
    accountId: 'WX-000021',
    address: 'Los Canelos 73',
    subject: 'Revisar medidor',
    status: 'in_progress',
    billingBlocked: true,
    readingState: 'revision',
    reading: { previous: 210, current: null },
    events: [
      { id: 'e8', at: '2026-12-05T12:30:00.000Z', channel: 'whatsapp', actor: 'customer', kind: 'case_opened', note: 'La ventana del medidor refleja la luz y no se alcanza a ver el número.' },
    ],
  },
];

/** Hilo local de solo lectura, separado de los identificadores de PostgreSQL. */
export const sampleCase: CaseItem = {
  caseId: 'MUESTRA-01',
  accountId: cliente.accountId,
  address: cliente.address,
  subject: 'Lectura ilegible · muestra multicanal',
  status: 'in_progress',
  billingBlocked: true,
  readingState: 'revision',
  reading: { previous: 120, current: null },
  events: [
    { id: 'sample-wa-1', at: '2026-12-02T11:01:00Z', channel: 'whatsapp', actor: 'customer', kind: 'case_opened', note: 'Hola, la foto del medidor se ve borrosa. ¿Pueden revisar la lectura?' },
    {
      id: 'sample-sip-1', at: '2026-12-02T11:05:00Z', channel: 'sip', kind: 'transcript',
      turns: [
        { speaker: 'agent', offsetSeconds: 0, text: 'Llamo por el reclamo que abriste por WhatsApp. La foto no permite confirmar el último dígito.' },
        { speaker: 'customer', offsetSeconds: 8, text: 'Entiendo. ¿Me van a cobrar igual este mes?' },
        { speaker: 'agent', offsetSeconds: 13, text: 'El cargo queda detenido. Podemos volver a leer el medidor el 9 de diciembre.' },
        { speaker: 'customer', offsetSeconds: 23, text: 'Sí, ese día puedo recibirles. Gracias.' },
      ],
    },
    { id: 'sample-wa-2', at: '2026-12-02T11:09:00Z', channel: 'whatsapp', actor: 'agent', kind: 'message', note: 'Confirmamos por WhatsApp la relectura del 9 de diciembre. El cargo seguirá detenido hasta validar la evidencia.' },
  ],
};

export function sortEvents(events: ClaimEvent[]): ClaimEvent[] {
  return [...events].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

export function clientTimeline(events: ClaimEvent[]): ClaimEvent[] {
  return sortEvents(events.filter((event) => event.channel !== 'internal' &&
    (event.kind === 'case_opened' || event.kind === 'message' || event.kind === 'transcript')));
}

export const channelLabel: Record<Channel, string> = {
  whatsapp: 'WhatsApp',
  sip: 'Voz SIP',
  web: 'Portal',
  internal: 'Sistema',
};

export const statusLabel: Record<CaseItem['status'], string> = {
  open: 'Abierto',
  in_progress: 'En seguimiento',
  resolved: 'Resuelto',
};

/** "10:39" si fue hoy; "05-12" si no (regla de lista de trabajo, Mesón). */
export function horaCorta(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const hoy = new Date();
  return d.toDateString() === hoy.toDateString()
    ? d.toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    : d.toLocaleDateString('es-CL', { day: '2-digit', month: '2-digit' });
}

export function fechaCorta(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('es-CL', { day: '2-digit', month: 'short', year: 'numeric' });
}

export function horaCortaDeTiempo(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
}

const fmt = new Intl.NumberFormat('es-CL');
export function formatM3(value: number): string { return fmt.format(value); }

/** Etiqueta de estado de lectura con su rol de color. */
export function readingBadge(state: ReadingState): { label: string; role: 'good' | 'warn' } {
  return state === 'revision' ? { label: 'Por revisar', role: 'warn' } : { label: 'Validada', role: 'good' };
}

/* ---------------- API persistente (PostgreSQL demo, mismo origen) ---------------- */

async function fetchJson(url: string, init?: RequestInit): Promise<unknown> {
  const response = await fetch((import.meta.env?.BASE_URL ?? '/').replace(/\/$/, '') + url, init);
  if (response.status === 401) window.dispatchEvent(new Event('alcubico-session-expired'));
  if (!response.ok) throw new Error(`API ${url}: ${response.status}`);
  return response.json();
}

/** Caso proyectado del cliente (sin notas internas) desde la base. */
function caseFromClientCase(c: {
  caseId: string; subject: string; status: 'open' | 'in_progress' | 'resolved';
  billingBlocked: boolean; events: ClaimEvent[];
}, accountId: string, address: string, readings: Reading[]): CaseItem {
  const ultima = readings[0];
  const anterior = readings[1];
  const current = ultima && ultima.legible ? ultima.value : null;
  const previous = anterior && anterior.legible ? anterior.value : 0;
  return {
    caseId: c.caseId, accountId, address, subject: c.subject, status: c.status,
    billingBlocked: c.billingBlocked,
    readingState: ultima && !ultima.legible ? 'revision' : 'validada',
    reading: { previous, current },
    events: c.events,
  };
}

/** GET /api/accounts/WX-000002 — hidrata el portal del cliente. */
export async function loadCliente(accountId: string): Promise<{ account: AccountPayload['account']; lecturas: Reading[]; caso: CaseItem | null } | null> {
  try {
    const data = await fetchJson(`/api/accounts/${accountId}`) as AccountPayload;
    if (!data || data.account.accountId !== accountId) return null;
    return {
      account: data.account, lecturas: data.readings,
      caso: data.case
        ? caseFromClientCase(data.case, data.account.accountId, data.account.address, data.readings)
        : null,
    };
  } catch {
    return null; // sin datos persistidos: la UI sigue con estado local (sin fallback de datos falsos)
  }
}

/** GET /api/cases — hidrata la bandeja admin (address y reading incluidos). */
export async function loadCases(): Promise<CaseItem[] | null> {
  try {
    const data = await fetchJson('/api/cases') as { cases: Array<CaseItem & { address?: string; reading?: { previous: number; current: number | null } }> };
    if (!Array.isArray(data.cases)) return null;
    return data.cases.map((c) => ({
      ...c,
      address: c.address ?? '',
      reading: c.reading ?? { previous: 0, current: null },
      readingState: c.readingState ?? (c.billingBlocked ? 'revision' : 'validada') as ReadingState,
    }));
  } catch {
    return null;
  }
}

/** POST mensaje del cliente (persistente). Devuelve evento o null si falló. */
export async function postMessage(caseId: string, note: string): Promise<ClaimEvent | null> {
  try {
    const out = await fetchJson(`/api/cases/${caseId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note }),
    }) as { event: ClaimEvent | null };
    return out.event ?? null;
  } catch {
    return null;
  }
}

/** POST respuesta del agente (persistente). Devuelve evento o null si falló. */
export async function postReply(caseId: string, note: string): Promise<ClaimEvent | null> {
  try {
    const out = await fetchJson(`/api/cases/${caseId}/reply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note }),
    }) as { event: ClaimEvent | null };
    return out.event ?? null;
  } catch {
    return null;
  }
}

/** POST solicitud de relectura (persistente, nota interna). */
export async function postRereading(caseId: string): Promise<boolean> {
  try {
    const out = await fetchJson(`/api/cases/${caseId}/request-rereading`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    }) as { ok: boolean };
    return out.ok === true;
  } catch {
    return false;
  }
}

export async function loadVoxiaCalls(caseId: string, signal: AbortSignal): Promise<{ enabled: boolean; calls: SipTranscript[] }> {
  const data = await fetchJson(`/api/cases/${encodeURIComponent(caseId)}/calls`, { signal }) as { enabled: boolean; calls: SipTranscript[] };
  if (typeof data?.enabled !== 'boolean' || !Array.isArray(data.calls)) throw new Error('Respuesta de voz inválida');
  return data;
}

export async function loadChannelMessages(caseId:string,signal:AbortSignal): Promise<CaseEvent[]> {
  const r=await fetchJson(`/api/cases/${encodeURIComponent(caseId)}/whatsapp`,{signal}) as {messages:CaseEvent[]};
  if(!Array.isArray(r.messages)) throw new Error('Respuesta de canal inválida');
  return r.messages;
}
