import type { SipTranscript } from './data';
import { ResponderChat } from './ResponderChat';
import { EnviosCaso } from './EnviosCaso';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import { ArrowDownLeft, ArrowLeft, ArrowUpRight, ChevronDown, MessageSquare, Phone, Search } from 'lucide-react';
import './whatsapp-inbox.css';

type Direction = 'incoming' | 'outgoing';
type Thread = { displayName?:string|null; id: string; at: string; direction: Direction; preview: string; count: number; link?: {caseId:string;accountId:string}|null;linkStatus?:string };
type Message = { id: string; at: string; direction: Direction; text: string; reply: string; images?: string[] };
type Snapshot<T> = { rows: T[] | null; error: boolean };

const endpoint = `${import.meta.env.BASE_URL}api/admin/whatsapp-inbox`;
const pollMs = 5_000;
const inboxTimeZone = 'America/Santiago';
const dayKey = new Intl.DateTimeFormat('en-CA', { timeZone: inboxTimeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
const shortDate = new Intl.DateTimeFormat('es-CL', { timeZone: inboxTimeZone, day: 'numeric', month: 'short' });
const fullDate = new Intl.DateTimeFormat('es-CL', { timeZone: inboxTimeZone, dateStyle: 'long' });
const clock = new Intl.DateTimeFormat('es-CL', { timeZone: inboxTimeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const mobileQuery = '(max-width: 720px)';
const isMobile = () => window.matchMedia(mobileQuery).matches;
function subscribeToMobile(change: () => void) {
  const media = window.matchMedia(mobileQuery);
  media.addEventListener('change', change);
  return () => media.removeEventListener('change', change);
}

const chatName = (id: string) => `Chat ${id.slice(0, 6).toUpperCase()}`;
const fold = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('es-CL');
const directionLabel = (direction: Direction) => direction === 'incoming' ? 'Entrante' : 'Saliente';
function stamp(at: string) {
  const value = Date.parse(at);
  return Number.isFinite(value) ? value : -Infinity;
}

function InboxTime({ at, showDate = false }: { at: string; showDate?: boolean }) {
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) return null;
  const hour = clock.format(date);
  const label = showDate && dayKey.format(date) !== dayKey.format(new Date())
    ? `${shortDate.format(date)} · ${hour}` : hour;
  return <time dateTime={at} title={`${fullDate.format(date)} · ${hour} (Chile continental)`}>{label}</time>;
}

function useInbox<T>(url: string | null, key: 'threads' | 'messages' | 'calls') {
  const [snapshot, setSnapshot] = useState<Snapshot<T>>({ rows: null, error: false });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!url) return;
    const resource=url;
    let active = true;
    let request: AbortController | null = null;
    let deadline: number | undefined;

    async function refresh() {
      if (request || document.visibilityState === 'hidden') return;
      const controller = new AbortController();
      request = controller;
      deadline = window.setTimeout(() => controller.abort(), 12_000);
      try {
        const response = await fetch(resource, { cache: 'no-store', signal: controller.signal });
        if (!active) return;
        if (response.status === 401) window.dispatchEvent(new Event('alcubico-session-expired'));
        if (!response.ok) throw new Error('Inbox unavailable');
        const payload = await response.json();
        const rows = payload?.[key];
        if (!Array.isArray(rows)) throw new Error('Invalid inbox response');
        if (active) setSnapshot({ rows, error: false });
      } catch {
        if (active) setSnapshot((current) => current.error ? current : { ...current, error: true });
      } finally {
        window.clearTimeout(deadline);
        request = null;
      }
    }

    void refresh();
    const timer = window.setInterval(refresh, pollMs);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      active = false;
      request?.abort();
      window.clearTimeout(deadline);
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [url, key, attempt]);

  return { ...snapshot, retry: () => setAttempt((current) => current + 1) };
}

function InboxError({ text, retry }: { text: string; retry: () => void }) {
  return <div className="wa-error">
    <span role="status">{text}</span>
    <button type="button" onClick={retry}>Reintentar</button>
  </div>;
}

function ackLabel(reply: string) {
  switch (reply) {
    case 'identification_accepted': return 'Identificación solicitada por WhatsApp';
    case 'pending': return 'Respuesta automática pendiente';
    case 'claimed': return 'Sin confirmación de respuesta automática';
    case 'accepted': return 'Acuse automático aceptado por Zernio';
    case 'manual_handled': return 'Respondido por Operaciones';
    case 'file_accepted': return 'Adjunto aceptado por Zernio';
    case 'file_uncertain': return 'Envío del adjunto sin confirmar';
    case 'ai_accepted': return 'Respuesta generada por IA aceptada por Zernio';
    case 'fallback_accepted': return 'Aviso de indisponibilidad aceptado por Zernio';
    case 'callback_queued': return 'Llamada solicitada por WhatsApp';
    case 'callback_placed': return 'Llamada saliente pedida a Voxia';
    case 'callback_failed': return 'No se pudo llamar';
    case 'callback_uncertain': return 'Llamada sin confirmar';
    case 'callback_done': return 'Llamada finalizada';
    default: return null;
  }
}

function FichaDelChat({thread}:{thread:Thread}) {
  const [open,setOpen]=useState(false);
  const [visited,setVisited]=useState(false);
  const panelId=useId();
  const trigger=useRef<HTMLButtonElement>(null), sheet=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(!open)return;
    const outside=(event:PointerEvent)=>{if(event.target instanceof Node&&!sheet.current?.contains(event.target))setOpen(false);};
    const escape=(event:globalThis.KeyboardEvent)=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();setOpen(false);trigger.current?.focus({preventScroll:true});}};
    document.addEventListener('pointerdown',outside);document.addEventListener('keydown',escape,true);
    return()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape,true);};
  },[open]);
  return <div className="wa-case-sheet" ref={sheet} data-open={open}>
    <button type="button" ref={trigger} className="wa-sheet-trigger" aria-controls={panelId} aria-expanded={open} onClick={()=>{setVisited(true);setOpen(current=>!current);}}>Ficha del caso<ChevronDown size={16} strokeWidth={1.5} aria-hidden="true"/></button>
    <div className="wa-sheet-popover" id={panelId} role="region" aria-label="Datos del caso" aria-hidden={!open} inert={!open}>
      {visited && (thread.link ? <div className="wa-sheet-body"><dl><div><dt>Cuenta de servicio</dt><dd>{thread.link.accountId}</dd></div><div><dt>Folio</dt><dd>{thread.link.caseId}</dd></div></dl>
        <EnviosCaso caseId={thread.link.caseId} active={open}/><a href={`?caso=${encodeURIComponent(thread.link.caseId)}#/admin/casos`}>Abrir caso y llamadas vinculadas</a></div>
        : <p className="wa-sheet-body">{thread.linkStatus==='unavailable'?'No se pudo comprobar el vínculo con la cuenta.':'Este chat todavía no tiene una cuenta verificada.'}</p>)}
    </div>
  </div>;
}

function BubbleText({text}:{text:string}) {
  const prefix='Transcripción de nota de voz: ';
  if(!text.startsWith(prefix))return <p>{text || 'Mensaje sin texto disponible'}</p>;
  return <details className="wa-transcript"><summary>Nota de voz · Ver transcripción</summary><p>{text.slice(prefix.length)}</p></details>;
}

function MessageHistory({ id, caseId, count, visible }: { id: string; caseId?: string; count?: number; visible: boolean }) {
  const { rows, error, retry } = useInbox<Message>(`${endpoint}/${encodeURIComponent(id)}`, 'messages');
  const voice = useInbox<SipTranscript>(caseId ? `${import.meta.env.BASE_URL}api/cases/${encodeURIComponent(caseId)}/calls` : null, 'calls');
  const timeline = useMemo(() => [
    ...(rows ?? []).map(message => ({ type:'whatsapp' as const, at:message.at, key:`wa:${message.id}`, message })),
    ...(voice.rows ?? []).map(call => ({ type:'sip' as const, at:call.at, key:`sip:${call.id}`, call })),
  ].sort((a,b)=>stamp(a.at)-stamp(b.at) || a.key.localeCompare(b.key)), [rows,voice.rows]);
  const scroller = useRef<HTMLDivElement>(null);
  const following = useRef(true);

  const lastId=timeline.at(-1)?.key;
  // A new chat starts at the latest message. Polling only follows if the reader is already there.
  useLayoutEffect(() => {
    const node = scroller.current;
    if (visible && node && following.current) node.scrollTop = node.scrollHeight;
  }, [lastId, visible]);

  let previousDay = '';
  return <>
    {error && <InboxError text={rows?.length ? 'No se pudo actualizar · Se muestra el último historial disponible' : 'No se pudo cargar el historial'} retry={retry} />}
    {voice.error && <InboxError text="No se pudieron actualizar las llamadas de este caso" retry={voice.retry} />}
    <div ref={scroller} className="wa-history wa-scroll" role="region" aria-label="Mensajes registrados" tabIndex={0}
      onScroll={({ currentTarget: node }) => {
        if (node.clientHeight) following.current = node.scrollHeight - node.scrollTop - node.clientHeight < 40;
      }}>
      {rows === null && !error && <p className="wa-notice" role="status">Cargando mensajes…</p>}
      {rows?.length === 0 && !timeline.length && (!caseId || voice.rows !== null) && !error && !voice.error && <p className="wa-notice" role="status">No hay mensajes en el registro de este chat</p>}
      {timeline.length > 0 && <>
        {count !== undefined && rows && count > rows.length && <p className="wa-window-note">Últimos {rows.length} de {count} mensajes de WhatsApp</p>}
        <ol className="wa-messages" role="list">
          {timeline.map((event) => {
            const date = new Date(event.at);
            const day = Number.isFinite(date.getTime()) ? dayKey.format(date) : '';
            const dateDivider = day && day !== previousDay ? fullDate.format(date) : null;
            previousDay = day;
            if (event.type === 'sip') return <li key={event.key} className="wa-message" data-channel="sip">
              {dateDivider && <div className="wa-date">{dateDivider}</div>}
              <details className="wa-call"><summary><Phone size={16} aria-hidden="true"/><strong>Llamada SIP · Voxia</strong><InboxTime at={event.at}/><span>Transcripción</span></summary>
                <ol aria-label="Turnos de la llamada">{event.call.turns.map((turn,index)=><li key={index}>
                  <strong>{turn.speaker==='customer'?'Cliente':'Agente de voz'}</strong> <small>+{Math.floor(turn.offsetSeconds/60)}:{String(Math.floor(turn.offsetSeconds%60)).padStart(2,'0')}</small>
                  <p>{turn.text}</p></li>)}</ol>
              </details></li>;
            const {message}=event;
            const ack = message.direction === 'incoming' ? ackLabel(message.reply) : null;
            return <li key={event.key} className="wa-message" data-channel="whatsapp" data-direction={message.direction}>
              {dateDivider && <div className="wa-date">{dateDivider}</div>}
              <div className="wa-bubble">
                <div className="wa-message-meta"><strong>{directionLabel(message.direction)}</strong><InboxTime at={message.at} /></div>
                {message.images?.map((img,i)=>{const src=`${endpoint}/${id}/images/${img}`;return <a key={img} className="wa-photo" href={src} target="_blank" rel="noopener noreferrer" aria-label={`Abrir imagen ${i+1} del mensaje en otra pestaña`}><img src={src} alt={`Imagen ${i+1} adjunta al mensaje`} loading="lazy"/></a>;})}
                <BubbleText text={message.text} />
                {ack && <small className="wa-ack">{ack}</small>}
              </div>
            </li>;
          })}
        </ol>
      </>}
    </div>
  </>;
}

export function WhatsAppInbox() {
  const list = useInbox<Thread>(endpoint, 'threads');
  const mobile = useSyncExternalStore(subscribeToMobile, isMobile);
  const [selectedId, select] = useState<string | null>(null);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const rail = useRef<HTMLUListElement>(null);
  const nextFocus = useRef<'back' | 'list' | null>(null);

  const threads = useMemo(() => (list.rows ?? []).slice().sort((a, b) =>
    stamp(b.at) - stamp(a.at) || a.id.localeCompare(b.id)), [list.rows]);
  const terms = fold(query).trim().split(/\s+/).filter(Boolean);
  const shown = terms.length ? threads.filter((thread) => {
    const text = fold(`${chatName(thread.id)} ${thread.id} ${thread.displayName??''} ${thread.link?.accountId??''} ${thread.link?.caseId??''} ${thread.preview}`);
    return terms.every((term) => text.includes(term));
  }) : threads;
  const selected = threads.find((thread) => thread.id === selectedId);
  const firstId = threads[0]?.id;

  useEffect(() => {
    if (!mobile && firstId) select((current) => current ?? firstId);
  }, [mobile, firstId]);

  useLayoutEffect(() => {
    if (nextFocus.current === 'back' && mobileOpen) back.current?.focus();
    if (nextFocus.current === 'list' && !mobileOpen) {
      const row = rail.current?.querySelector<HTMLButtonElement>('[aria-current="true"]');
      (row ?? search.current)?.focus();
    }
    nextFocus.current = null;
  }, [mobileOpen]);

  function openThread(id: string) {
    if (mobile) nextFocus.current = 'back';
    select(id);
    setMobileOpen(true);
  }

  function returnToThreads() {
    nextFocus.current = 'list';
    setMobileOpen(false);
  }

  function moveRowFocus(event: KeyboardEvent<HTMLUListElement>) {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
    const index = buttons.indexOf(event.target as HTMLButtonElement);
    if (index === -1) return;
    event.preventDefault();
    const target = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
      : Math.max(0, Math.min(buttons.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)));
    buttons[target]?.focus();
  }

  const countText = `${threads.length} ${threads.length === 1 ? 'conversación' : 'conversaciones'}`;

  return <main className="wa-work" id="admin-main" tabIndex={-1} data-open={mobileOpen}>
    <section className="wa-rail" aria-labelledby="wa-title">
      <header className="wa-rail-head">
        <div className="wa-title-line">
          <h1 id="wa-title">WhatsApp</h1>
          <span className="wa-caption">Atención de operaciones</span>
        </div>
        <label className="wa-search">
          <Search size={16} strokeWidth={1.5} aria-hidden="true" />
          <input ref={search} type="search" aria-label="Buscar nombre, cuenta o mensaje" placeholder="Buscar nombre, cuenta o mensaje" value={query}
            onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => {
              if (event.key === 'Escape' && query) { event.preventDefault(); setQuery(''); }
            }} />
        </label>
      </header>
      <div className="wa-list-body wa-scroll">
        {list.rows && <div className="wa-list-meta wa-caption">
          <span>{terms.length ? `${shown.length} de ${countText}` : countText}</span>
          <span>Por actividad</span>
        </div>}
        {list.error && <InboxError text={list.rows?.length ? 'No se pudo actualizar · Se muestra la última lista disponible' : 'No se pudo cargar la bandeja'} retry={list.retry} />}
        {list.rows === null && !list.error && <p className="wa-notice" role="status">Cargando conversaciones…</p>}
        {list.rows?.length === 0 && !list.error && <p className="wa-notice" role="status">Todavía no hay conversaciones en el registro</p>}
        {threads.length > 0 && shown.length === 0 && <p className="wa-notice" role="status">Ningún chat coincide con tu búsqueda</p>}
        {shown.length > 0 && <ul ref={rail} className="wa-threads" role="list" onKeyDown={moveRowFocus}>
          {shown.map((thread) => {
            const DirectionIcon = thread.direction === 'incoming' ? ArrowDownLeft : ArrowUpRight;
            return <li key={thread.id}>
              <button type="button" className="wa-thread-row" aria-current={selectedId === thread.id ? true : undefined}
                aria-controls="wa-detail" onClick={() => openThread(thread.id)}>
                <strong>{thread.displayName || thread.link?.accountId || chatName(thread.id)}</strong>
                <InboxTime at={thread.at} showDate />
                <span className="wa-preview">
                  <DirectionIcon size={16} strokeWidth={1.5} aria-hidden="true" />
                  <span className="wa-visually-hidden">{directionLabel(thread.direction)}: </span>
                  <span className="wa-preview-text">{thread.preview || 'Mensaje sin texto disponible'}</span>
                </span>
              </button>
            </li>;
          })}
        </ul>}
      </div>
    </section>
    <section className="wa-log" id="wa-detail" aria-labelledby="wa-detail-title" onKeyDown={(event) => {
      if (event.key === 'Escape' && mobile && mobileOpen) returnToThreads();
    }}>
      <header className="wa-detail-head">
        <button ref={back} type="button" className="wa-back" onClick={returnToThreads} aria-label="Volver a conversaciones">
          <ArrowLeft size={16} strokeWidth={1.5} aria-hidden="true" />
        </button>
        <div className="wa-detail-heading">
          <h2 id="wa-detail-title">{selected?.displayName || selected?.link?.accountId || (selectedId ? chatName(selectedId) : 'Historial de WhatsApp')}</h2>
          {selected && <span className="wa-caption">{selected.count === 1 ? '1 mensaje registrado' : `${selected.count} mensajes registrados`}</span>}
        </div>
      </header>
      {selected && <FichaDelChat key={`sheet:${selected.id}:${selected.link?.caseId??''}`} thread={selected}/>}
      {selectedId
        ? <MessageHistory key={`history:${selectedId}:${selected?.link?.caseId??''}`} id={selectedId} caseId={selected?.link?.caseId} count={selected?.count} visible={!mobile || mobileOpen} />
        : <div className="wa-empty-detail"><MessageSquare size={16} strokeWidth={1.5} aria-hidden="true" />Selecciona una conversación para revisar su historial</div>}
      {selected && <ResponderChat key={`reply:${selected.id}`} id={selected.id}/>}
      <footer className="wa-log-foot wa-caption">El registro no confirma entrega ni lectura</footer>
    </section>
  </main>;
}
