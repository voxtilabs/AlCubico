import { UsuariosAdmin } from './UsuariosAdmin';
import { MetricasAdmin } from './MetricasAdmin';
import { WhatsAppInbox } from './WhatsAppInbox';
import { GestionAdmin } from './GestionAdmin';
import { OficinaCliente } from './OficinaCliente';
import { AlcubicoBrand, brandName } from './AlcubicoBrand';
import { OficinaHeader } from './OficinaHeader';
import { EnviosCaso } from './EnviosCaso';
import { Access, type Session, type SessionActions } from './Access';
import { Galeria } from './CapturasCliente';
import './access.css';
import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  AlertTriangle, ArrowLeft, Check, ChevronDown, Gauge, Image, Inbox, LockKeyhole, Users, BarChart3, MessageSquare, ReceiptText, Search, Send, X,
} from 'lucide-react';
import './app.css';
import './meson-polish.css';
import './portal-visual.css';
import {
  channelLabel, fechaCorta, formatM3, horaCorta, horaCortaDeTiempo,
  loadCases, loadChannelMessages, loadVoxiaCalls, postReply,
  postRereading, readingBadge, sortEvents, statusLabel,
  type CaseItem, type ClaimEvent, type NewClaimEvent, type SipTranscript,
} from './data';

const clientPath = '#/cliente';
const adminPath = '#/admin';
const adminAreas = [
  { id: 'atencion', label: 'Atención', href: adminPath, Icon: Inbox },
  { id: 'casos', label: 'Casos y llamadas', href: '#/admin/casos', Icon: MessageSquare },
  { id: 'lecturas', label: 'Lecturas', href: '#/admin/lecturas', Icon: Gauge },
  { id: 'metricas', label: 'Métricas', href: '#/admin/metricas', Icon: BarChart3 },
  { id: 'usuarios', label: 'Usuarios', href: '#/admin/usuarios', Icon: Users },
  { id: 'cobranza', label: 'Cobranza', href: '#/admin/cobranza', Icon: ReceiptText },
] as const;

function readRoute() {
  return adminAreas.some(({ href }) => href === window.location.hash) ? window.location.hash : clientPath;
}

function App({ session, sessionActions }: { session: Session; sessionActions: SessionActions }) {
  const [route, setRoute] = useState(readRoute);
  const admin = session.role === 'admin';
  const [cases, setCases] = useState<CaseItem[] | null>(null);
  const [adminDbDown, setAdminDbDown] = useState(false);
  const readOnly = !cases?.length;
  const modeKey = admin ? 'alcubico-mode' : 'alcubico-oficina-mode';
  const [mode, setMode] = useState<'dia' | 'noche'>(() => {
    let saved: string | null = null;
    try { saved = localStorage.getItem(modeKey); } catch { /* Storage may be blocked. */ }
    if (saved === 'dia' || saved === 'noche') return saved;
    if (!admin) return 'noche';
    return typeof window.matchMedia !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'noche' : 'dia';
  });

  useEffect(() => {
    document.documentElement.dataset.mode = mode;
    try { localStorage.setItem(modeKey, mode); } catch { /* Theme still works in memory. */ }
  }, [mode, modeKey]);

  useEffect(() => {
    const onHash = () => setRoute(readRoute());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    document.title = (admin ? (route.endsWith('/lecturas')?'Control de lecturas':route.endsWith('/cobranza')?'Cobranza':route.endsWith('/usuarios')?'Usuarios':route.endsWith('/metricas')?'Métricas':'Bandeja') : 'Mi cuenta') + ' · ' + brandName;
  }, [admin,route]);

  useEffect(() => {
    let cancelled = false;
    // El cliente solo solicita su proyección; la bandeja pide todos los casos.
    // Sin ruta de muestra: si la API no responde, se muestra el error (sin
    // reemplazar los datos por registros locales ficticios).
    if (admin && (route.endsWith('/casos') || (route===adminPath && Boolean(new URLSearchParams(window.location.search).get('caso'))))) {
      void loadCases().then((items) => {
        if (cancelled) return;
        setAdminDbDown(items === null);
        setCases(items);
      });
    }
    return () => { cancelled = true; };
  }, [admin, route, session.accountId]);

  // Escrituras persistidas en PostgreSQL (recarga → siguen ahí). Si el POST
  // falla, el evento NO se muestra: no hay estado ficticio de éxito.
  const [storeError, setStoreError] = useState<string | null>(null);

  async function append(caseId: string, entry: NewClaimEvent): Promise<boolean> {
    if (readOnly) return false;
    const persist = entry.channel === 'web' && entry.actor === 'agent' && entry.kind === 'message'
        ? postReply(caseId, entry.note)
        : entry.channel === 'internal' && entry.actor === 'agent' && entry.kind === 'note'
          ? postRereading(caseId)
          : null;
    if (!persist) return false;
    setStoreError(null);
    const out = await persist;
    if (!out) {
      setStoreError('No se pudo guardar el cambio. Intenta otra vez.');
      return false;
    }
    if (out === true) {
      const items = await loadCases();
      if (items) setCases(items);
      else setStoreError('La solicitud interna se guardó, pero no se pudo actualizar la bandeja. Recarga la página para verla.');
      return true;
    }
    const patched = (item: CaseItem): CaseItem => item.caseId === caseId
      ? { ...item, events: [...item.events, out] }
      : item;
    setCases((current) => current && current.map(patched));
    return true;
  }

  const onMode = () => setMode((current) => current === 'dia' ? 'noche' : 'dia');
  if (!admin) return <OficinaCliente mode={mode} onMode={onMode} sessionActions={sessionActions} />;
  const area = adminAreas.find(({ href }) => href === route) ?? adminAreas[0];
  return <div className="portal-admin-shell" data-office-mode={mode} data-area={area.id}>
    <SkipLink target={area.id === 'atencion' || area.id === 'casos' ? 'admin-main' : 'gestion-main'} />
    <div className="admin-sidebar">
      <AlcubicoBrand />
      <nav className="gestion-nav" aria-label={`Administración de ${brandName}`}>
        {adminAreas.filter(item=>item.id!=='usuarios'||session.manageUsers===true).map(({ id, label, href, Icon }) =>
          <a key={id} href={href} aria-current={area.id === id ? 'page' : undefined}>
            <Icon size={18} strokeWidth={1.7} aria-hidden="true" />
            {label}
          </a>)}
      </nav>
    </div>
    <div className="admin-workspace">
      <OficinaHeader mode={mode} onMode={onMode} accountLabel="Operaciones" sessionActions={sessionActions} workspaceTitle={area.label} />
      {area.id==='metricas'? <MetricasAdmin/> : area.id==='usuarios'? (session.manageUsers ? <UsuariosAdmin/> : <main id="gestion-main" className="gestion" tabIndex={-1}><h1>Acceso restringido</h1><p className="gestion-description">Operaciones aún no tiene habilitada la administración de accesos. Pide a administración que habilite el permiso de gestión de usuarios para esta cuenta.</p></main>) : area.id==='atencion' && !new URLSearchParams(window.location.search).get('caso') ? <WhatsAppInbox/> : area.id==='cobranza' || area.id==='lecturas' ? <GestionAdmin key={area.id} area={area.id} /> : cases
        ? <AdminPortal key={route} cases={cases} append={append} storeError={storeError}
            clearStoreError={() => setStoreError(null)} readOnly={readOnly} />
        : <main className="admin-main admin-loading" id="admin-main" tabIndex={-1}>
            <p role={adminDbDown ? 'alert' : 'status'}>{adminDbDown ? 'No se pudo cargar la bandeja.' : 'Cargando la bandeja…'}</p>
          </main>}
    </div>
  </div>;
}

type PortalProps = {
  append: (id: string, entry: NewClaimEvent) => Promise<boolean>;
  storeError: string | null;
  clearStoreError: () => void;
  readOnly: boolean;
};

function SkipLink({ target }: { target: string }) {
  return <a className="skip-link" href={`#${target}`} onClick={(event) => {
    event.preventDefault();
    document.getElementById(target)?.focus();
  }}>Saltar al contenido</a>;
}

function EventTime({ at }: { at: string }) {
  return <time dateTime={at}>{fechaCorta(at)} · {horaCortaDeTiempo(at)}</time>;
}

/* ---------- Portal del administrador: bandeja Mesón de tres paneles ----------
   Izquierda: lista compacta de casos (búsqueda, filtros, selección).
   Centro: la conversación del caso en un único hilo.
   Derecha: ficha contextual del MISMO caso (medidor, cargo, evidencia, acción). */

type AdminFilter = 'review' | 'open' | 'all';
type AdminPanel = 'lista' | 'hilo' | 'ficha';

const adminFilters: { value: AdminFilter; label: string }[] = [
  { value: 'review', label: 'Por revisar' },
  { value: 'open', label: 'Abiertos' },
  { value: 'all', label: 'Todos' },
];

function caseReview(item: CaseItem) {
  return item.readingState === 'revision' || item.billingBlocked;
}

function rereadingRequested(item: CaseItem) {
  return item.events.some((event) => event.kind === 'note' && event.channel === 'internal'
    && event.actor === 'agent' && event.note.startsWith('Solicitud de relectura registrada'));
}

function caseNextStep(item: CaseItem) {
  if (caseReview(item)) return rereadingRequested(item) ? 'Dar seguimiento a la relectura' : 'Revisar la evidencia';
  return item.status === 'resolved' ? 'Sin acción pendiente' : 'Revisar el hilo del reclamo';
}

function portalMessages(item: CaseItem) {
  // El campo channel por sí solo no acredita la procedencia de WhatsApp o voz.
  return sortEvents(item.events).filter((event): event is Exclude<ClaimEvent, { kind: 'transcript' }> => event.channel === 'web' && event.kind === 'message');
}

function AdminPortal({ cases, append, storeError, clearStoreError, readOnly }: PortalProps & { cases: CaseItem[] }) {
  const [initialId] = useState(() => {
    const id = new URLSearchParams(window.location.search).get('caso');
    return id && /^C-[0-9]{6}-[0-9]{6}$/.test(id) && cases.some(c => c.caseId === id) ? id : null;
  });
  const [selectedId, setSelectedId] = useState<string | null>(initialId);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<AdminFilter>('all');
  const [panel, setPanel] = useState<AdminPanel>(initialId ? 'hilo' : 'lista');
  const focusTarget = useRef<string | null>(null);
  const query = search.trim().toLocaleLowerCase('es-CL');
  const visibleCases = [...cases].sort((a,b) => (Date.parse(b.lastContact?.at ?? '') || 0) - (Date.parse(a.lastContact?.at ?? '') || 0)).filter((item) => {
    if (filter === 'review' && !caseReview(item)) return false;
    if (filter === 'open' && item.status === 'resolved') return false;
    return `${item.subject} ${item.caseId} ${item.accountId} ${item.address} ${item.lastContact?.channel ?? ''} ${item.lastContact?.note ?? ''}`.toLocaleLowerCase('es-CL').includes(query);
  });
  const selected = visibleCases.find((item) => item.caseId === selectedId) ?? visibleCases[0];

  useEffect(() => {
    const target = focusTarget.current;
    if (!target) return;
    focusTarget.current = null;
    (document.getElementById(target) ?? document.getElementById('queue-title'))?.focus();
  }, [selectedId, panel]);

  function openCase(id: string) {
    clearStoreError();
    focusTarget.current = 'admin-case-title';
    setSelectedId(id);
    setPanel('hilo');
  }

  function backToLista() {
    clearStoreError();
    focusTarget.current = selected ? `admin-row-${selected.caseId}` : 'queue-title';
    setPanel('lista');
  }

  function openFicha() {
    clearStoreError();
    focusTarget.current = 'admin-ficha-title';
    setPanel('ficha');
  }

  function backFromFicha() {
    clearStoreError();
    focusTarget.current = 'ver-ficha';
    setPanel('hilo');
  }

  return (
    <div className="admin-shell">
      <main className="admin-main" id="admin-main" tabIndex={-1}>
        <h1 className="sr-only">Atención</h1>
        {storeError ? <div className="admin-alert" role="alert"><span>{storeError}</span><button className="icon-button" type="button" onClick={clearStoreError} aria-label="Cerrar aviso"><X size={16} strokeWidth={1.5} aria-hidden="true" /></button></div> : null}
        <div className="meson" data-panel={panel} onKeyDown={event=>{
          if(event.key==='Escape' && panel==='ficha'){event.preventDefault();backFromFicha();}
        }}>
          <section className="meson-lista" aria-labelledby="queue-title">
            <div className="meson-list-head">
              <h2 id="queue-title" tabIndex={-1}>Bandeja</h2>
            </div>
            <label className="meson-search">
              <Search size={16} strokeWidth={1.5} aria-hidden="true" />
              <span className="sr-only">Buscar cuenta o reclamo</span>
              <input type="search" value={search} onChange={(event) => {setSearch(event.target.value);if(panel==='ficha')setPanel('lista');}} placeholder="Cuenta, caso o mensaje" />
            </label>
            <div className="admin-filters" role="group" aria-label="Filtrar casos">
              {adminFilters.map(({ value, label }) => <button key={value} type="button" aria-pressed={filter === value} onClick={() => {setFilter(value);if(panel==='ficha')setPanel('lista');}}>{label}</button>)}
            </div>
            <div className="meson-list-scroll">
              {visibleCases.length ? <ul className="admin-case-list" aria-label="Casos de la bandeja">
                {visibleCases.map((item) => {
                  const review = caseReview(item);
                  const latest = item.lastContact ?? portalMessages(item).at(-1);
                  const active = selected?.caseId === item.caseId;
                  return <li key={item.caseId}>
                    <button id={`admin-row-${item.caseId}`} className={`admin-case-row${active ? ' row-active' : ''}`} type="button" aria-current={active ? 'true' : undefined} onClick={() => openCase(item.caseId)}>
                      <span className="row-top"><strong>{item.subject}</strong>{latest ? <time dateTime={latest.at}>{horaCorta(latest.at)}</time> : null}</span>
                      <span className="row-preview">{latest ? `${channelLabel[latest.channel]} · ${latest.note}` : 'Ver historial del caso'}</span>
                      <span className="row-meta"><span className="mono">{item.accountId}</span>{item.address ? ` · ${item.address}` : ''}</span>
                      <span className="row-tags"><span className={`row-state${review ? ' row-state-warn' : ''}`}>{review ? 'Por revisar' : statusLabel[item.status]}</span></span>
                    </button>
                  </li>;
                })}
              </ul> : <div className="meson-empty">{!cases.length ? 'No hay casos registrados' : query ? 'No hay coincidencias con esta búsqueda' : filter === 'review' ? 'No hay lecturas ni cargos por revisar' : 'No hay casos con este filtro'}</div>}
            </div>
            <p className="meson-list-foot admin-meta" role="status">{visibleCases.length} de {cases.length} casos</p>
          </section>

          <div className="meson-case">
            <section className="meson-hilo" aria-labelledby={selected ? 'admin-case-title' : 'hilo-empty-title'}>
              {selected
                ? <AdminCaseDetail key={selected.caseId} item={selected} append={append} readOnly={readOnly} onBack={backToLista} fichaOpen={panel==='ficha'} onOpenFicha={panel==='ficha' ? backFromFicha : openFicha} />
                : <div className="panel-empty"><h2 id="hilo-empty-title">Selecciona un caso</h2><p className="admin-meta">El hilo del caso se abre aquí.</p></div>}
            </section>
            <aside id="panel-ficha" className="meson-ficha" hidden={panel!=='ficha' || !selected} aria-label="Ficha del caso">
              {selected && panel==='ficha' && <AdminCaseFicha key={selected.caseId} item={selected} append={append} readOnly={readOnly} onBack={backFromFicha} />}
            </aside>
          </div>
        </div>
      </main>
    </div>
  );
}

/* ---- Centro: la conversación del caso en un único hilo ---- */

function AdminCaseDetail({ item, append, readOnly, onBack, fichaOpen, onOpenFicha }: {
  item: CaseItem;
  append: PortalProps['append'];
  readOnly: boolean;
  onBack: () => void;
  fichaOpen: boolean;
  onOpenFicha: () => void;
}) {
  const [composing, setComposing] = useState(false);
  const [reply, setReply] = useState('');
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState(false);
  const replyInput = useRef<HTMLTextAreaElement>(null);
  const replyButton = useRef<HTMLButtonElement>(null);
  const restoreReplyFocus = useRef(false);
  const [voice, setVoice] = useState<{ enabled: boolean; calls: SipTranscript[] } | null>(null);
  const [waMessages,setWaMessages]=useState<Awaited<ReturnType<typeof loadChannelMessages>>>([]);
  const [waFailed,setWaFailed]=useState(false);
  const [voiceFailed, setVoiceFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const refresh = () => loadVoxiaCalls(item.caseId, controller.signal).then(data => {
      if (!controller.signal.aborted) { setVoice(data); setVoiceFailed(false); }
    }).catch(() => { if (!controller.signal.aborted) setVoiceFailed(true); });
    const channels=()=>{void refresh(); void loadChannelMessages(item.caseId,controller.signal).then(rows=>{if(!controller.signal.aborted){setWaMessages(rows);setWaFailed(false);}}).catch(()=>{if(!controller.signal.aborted)setWaFailed(true);});};
    channels(); const timer = window.setInterval(channels, 15000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [item.caseId]);
  const events = [...portalMessages(item), ...waMessages, ...(voice?.calls ?? [])].sort((a,b) => Date.parse(a.at) - Date.parse(b.at));
  const calls = voice?.calls.length ?? 0;

  useEffect(() => {
    if (composing) replyInput.current?.focus();
    else if (restoreReplyFocus.current) {
      restoreReplyFocus.current = false;
      replyButton.current?.focus();
    }
  }, [composing]);

  async function saveReply(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const note = reply.trim();
    if (!note || readOnly || pending) return;
    setSaved(false);
    setPending(true);
    if (await append(item.caseId, { channel: 'web', actor: 'agent', kind: 'message', note })) {
      setReply('');
      setSaved(true);
    }
    setPending(false);
  }

  function toggleReply() {
    if (composing) restoreReplyFocus.current = true;
    setComposing(!composing);
  }

  return (
    <>
      <div className="hilo-head">
        <button className="meson-back" type="button" onClick={onBack} aria-label="Volver a casos"><ArrowLeft size={16} strokeWidth={1.5} aria-hidden="true" /><span>Casos</span></button>
        <div className="hilo-person">
          <h2 id="admin-case-title" tabIndex={-1}>{item.subject}</h2>
          <p><span className="mono">{item.accountId}</span>{item.address ? ` · ${item.address}` : ''} · <span className="mono">{item.caseId}</span></p>
        </div>
        <button id="ver-ficha" className="meson-ficha-btn" type="button" onClick={onOpenFicha} aria-expanded={fichaOpen} aria-controls="panel-ficha">Ficha del caso <ChevronDown size={16} aria-hidden="true" /></button>
      </div>
      <div className="hilo-content">
        {(waFailed || voiceFailed || calls>0) && <p className="meson-traffic admin-meta">
          {waFailed && 'No se pudo actualizar WhatsApp · '}
          {voiceFailed ? 'No se pudieron actualizar las llamadas' : voice?.enabled
            ? `Voz SIP · ${calls === 1 ? '1 llamada vinculada' : `${calls} llamadas vinculadas`} (últimas 10)`
            : 'Sin llamadas vinculadas'}
        </p>}
        <div className="admin-thread">
          {events.length ? <ol className="admin-events" aria-label="Historial cronológico del caso" data-case={item.caseId}>
            {events.map((entry) => entry.kind === 'transcript' ? <li key={entry.id} className="admin-event" data-channel="sip">
              <details><summary>Llamada SIP · <EventTime at={entry.at} /> · Ver transcripción</summary>
                <ol className="transcript-turns" aria-label="Turnos de la llamada">{entry.turns.map((turn,index) => <li key={index}>
                  <strong>{turn.speaker === 'customer' ? 'Cliente' : 'Agente de voz'}</strong> <span className="mono">+{Math.floor(turn.offsetSeconds / 60)}:{String(Math.floor(turn.offsetSeconds % 60)).padStart(2, '0')}</span>
                  <p>{turn.text}</p></li>)}</ol></details>
            </li> : <li key={entry.id} className="admin-event" data-channel={entry.channel} data-actor={entry.actor}>
              <div className="admin-event-meta"><strong>{entry.actor === 'customer' ? 'Cliente' : entry.actor === 'agent' ? 'Atención' : 'Sistema'}</strong><span>{channelLabel[entry.channel]}</span><EventTime at={entry.at} /></div>
              <p>{entry.note}</p>
            </li>)}
          </ol> : (
            <div className="hilo-empty-events">
              <MessageSquare size={25} strokeWidth={1.55} aria-hidden="true" />
              <p>Aún no hay mensajes en este caso.</p>
            </div>
          )}
        </div>
      </div>
      {!readOnly && <div className="admin-reply">
        {!composing ? <button ref={replyButton} className="admin-secondary admin-start-reply" type="button" onClick={toggleReply}>Redactar respuesta</button> : <form onSubmit={saveReply}>
          <label htmlFor="reply-input">Respuesta manual</label>
          <textarea ref={replyInput} id="reply-input" rows={3} maxLength={1000} readOnly={!!pending} value={reply} onChange={(event) => setReply(event.target.value)} aria-describedby="admin-reply-hint" />
          <div className="admin-reply-actions"><button className="send-button" type="submit" disabled={!reply.trim() || !!pending}>Registrar en el portal</button><button className="admin-secondary" type="button" onClick={toggleReply}>Cerrar redactor</button></div>
          <p id="admin-reply-hint" className="admin-meta">Visible en el portal del cliente. No se envía por WhatsApp ni voz.</p>
        </form>}
        <div role="status" className="admin-meta">{pending ? 'Guardando respuesta…' : saved ? 'Respuesta registrada en el hilo' : ''}</div>
      </div>}
    </>
  );
}

/* ---- Derecha: ficha contextual del mismo caso ---- */

function AdminCaseFicha({ item, append, readOnly, onBack }: {
  item: CaseItem;
  append: PortalProps['append'];
  readOnly: boolean;
  onBack: () => void;
}) {
  const { current, previous } = item.reading;
  const review = item.readingState === 'revision';
  const blocked = item.billingBlocked;
  const [requestState, setRequestState] = useState<'idle' | 'pending' | 'saved'>('idle');
  const requested = rereadingRequested(item);
  const canRequestRereading = blocked && !requested && !readOnly;
  // La API usa cero cuando falta una lectura anterior legible.
  const consumption = review || blocked || current === null || previous === 0 ? null : current - previous;
  const badge = current === null && !review ? null : readingBadge(item.readingState);

  return (
    <>
      <div className="ficha-head">
        <button className="meson-close" type="button" onClick={onBack} aria-label="Cerrar ficha y volver al hilo"><X size={16} strokeWidth={1.5} aria-hidden="true" /></button>
        <div className="ficha-title">
          <div className="ficha-heading-meta">
            <h2 id="admin-ficha-title" tabIndex={-1}>Ficha del caso</h2>
            <span className={`state-pill ${item.status === 'open' ? 'pill-warning' : 'pill-good'}`}>{statusLabel[item.status]}</span>
          </div>
          <p className="ficha-compact-id admin-meta mono">{item.caseId}</p>
        </div>
      </div>
      <div className="ficha-scroll">
        <section className="detail-section" aria-labelledby="ficha-reading-title">
          <div className="section-title">
            <h3 id="ficha-reading-title">Lectura del medidor</h3>
            {badge && (
              <span className={`ficha-reading-status ${badge.role === 'warn' ? 'state-warn' : 'state-good'}`}>
                {badge.role === 'warn' ? <AlertTriangle size={13} aria-hidden="true" /> : <Check size={13} aria-hidden="true" />}
                {badge.label}
              </span>
            )}
          </div>
          <dl className="ficha-meter">
            <div className="ficha-meter-current">
              <dt>Lectura actual</dt>
              <dd className={current === null ? undefined : 'mono'}>{current === null ? 'Sin lectura' : `${formatM3(current)} m³`}</dd>
            </div>
            <div><dt>Anterior</dt><dd className={previous === 0 ? undefined : 'mono'}>{previous === 0 ? 'Sin dato confirmado' : `${formatM3(previous)} m³`}</dd></div>
            <div className="ficha-consumption">
              <dt>{consumption === null ? 'Consumo del período' : 'Consumo calculado'}</dt>
              <dd>{consumption === null ? (blocked || review ? 'Pendiente de validación' : 'Sin datos suficientes') : `${formatM3(consumption)} m³`}</dd>
            </div>
          </dl>
          <div className="ficha-evidence">
            <Image size={16} aria-hidden="true" />
            <div className="ficha-evidence-body">
              <strong>Evidencia</strong>
              <Galeria account={item.accountId} titulo={null} textoVacio="Sin archivo adjunto" />
            </div>
          </div>
        </section>
        <section className="detail-section ficha-next" aria-labelledby="ficha-action-title">
          <div className="section-title"><h3 id="ficha-action-title" tabIndex={-1}>Siguiente acción</h3></div>
          {(!blocked || requested) && <p className="ficha-next-step">{caseNextStep(item)}</p>}
          {blocked && (
            <div className="ficha-blocked-note">
              <LockKeyhole size={15} aria-hidden="true" />
              <div>
                <strong>Cargo detenido</strong>
                <p>Se requiere validar la evidencia. No se estima el dígito faltante.</p>
              </div>
            </div>
          )}
          {requested && <p className="ficha-operation-status" role="status">Solicitud interna de relectura registrada</p>}
          {blocked && readOnly && !requested && <p className="ficha-operation-status">Sin solicitud de relectura registrada</p>}
        </section>
        <details className="detail-section ficha-facts">
          <summary><span>Datos del caso</span><ChevronDown size={15} aria-hidden="true" /></summary>
          <dl className="ficha-kv ficha-case-facts">
            <div><dt>Cuenta</dt><dd className="mono">{item.accountId}</dd></div>
            <div><dt>Dirección</dt><dd>{item.address || '—'}</dd></div>
            <div><dt>Reclamo</dt><dd>{item.subject}</dd></div>
          </dl>
        </details>
        <EnviosCaso caseId={item.caseId} />
      </div>
      {canRequestRereading && <div className="ficha-footer">
        <button className="admin-secondary ficha-action" type="button" title="Registrar solicitud interna de relectura" disabled={requestState !== 'idle'} onClick={async (event) => {
          const button = event.currentTarget;
          const returnFocus = document.activeElement === button;
          setRequestState('pending');
          const saved = await append(item.caseId, { channel: 'internal', actor: 'agent', kind: 'note', note: 'Solicitud de relectura' });
          setRequestState(saved ? 'saved' : 'idle');
          if (saved && returnFocus && (document.activeElement === button || document.activeElement === document.body)) {
            document.getElementById('ficha-action-title')?.focus();
          }
        }} id="admin-rereading">{requestState === 'pending' ? 'Registrando…' : requestState === 'saved' ? 'Solicitud registrada' : 'Solicitar relectura'}</button>
      </div>}
    </>
  );
}

createRoot(document.getElementById('root')!).render(
  <Access>{(session, sessionActions) => <App session={session} sessionActions={sessionActions} />}</Access>,
);
