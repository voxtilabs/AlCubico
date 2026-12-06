import { EnviosCaso } from './EnviosCaso';
import { Access, type Session } from './Access';
import { ClientTelemetria, cuentaConTelemetria } from './ClientTelemetria';
import './access.css';
import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  AlertTriangle, ArrowLeft, ArrowRight, Check, ClipboardList, Droplets, Gauge, History,
  Image, MessageSquare, Moon, Search, Send, ShieldCheck, Sun, Waves, X,
} from 'lucide-react';
import './app.css';
import './meson-polish.css';
import './mi-cuenta.css';
import {
  channelLabel, fechaCorta, formatM3, horaCorta, horaCortaDeTiempo,
  loadCases, loadCliente, loadChannelMessages, loadVoxiaCalls, postMessage, postReply,
  postRereading, readingBadge, sortEvents, statusLabel,
  type AccountPayload, type CaseItem, type ClaimEvent, type NewClaimEvent, type Reading, type SipTranscript,
} from './data';

const clientPath = '#/cliente';
const adminPath = '#/admin';

function readRoute() {
  return window.location.hash === adminPath ? adminPath : clientPath;
}

function App({ session }: { session: Session }) {
  const [route, setRoute] = useState(readRoute);
  const admin = session.role === 'admin';
  const [cases, setCases] = useState<CaseItem[] | null>(null);
  const [casoCliente, setCasoCliente] = useState<CaseItem | null>(null);
  const [account, setAccount] = useState<AccountPayload['account'] | null>(null);
  const [lecturas, setLecturas] = useState<Reading[]>([]);
  const [adminDbDown, setAdminDbDown] = useState(false);
  const [clientDbDown, setClientDbDown] = useState(false);
  const [reload, setReload] = useState(0);
  const cuentaVinculada = !admin && session.accountId === cuentaConTelemetria;
  const readOnly = admin ? !cases?.length : !casoCliente;
  const [mode, setMode] = useState<'dia' | 'noche'>(() => {
    let saved: string | null = null;
    try { saved = localStorage.getItem(admin ? 'alcubico-mode' : 'alcubico-client-mode'); } catch { /* Storage may be blocked. */ }
    if (saved === 'dia' || saved === 'noche') return saved;
    if (!admin) return 'noche';
    return typeof window.matchMedia !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'noche' : 'dia';
  });

  useEffect(() => {
    document.documentElement.dataset.mode = mode;
    try { localStorage.setItem(admin ? 'alcubico-mode' : 'alcubico-client-mode', mode); } catch { /* Theme still works in memory. */ }
  }, [mode,admin]);

  useEffect(() => {
    const onHash = () => setRoute(readRoute());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    document.title = admin ? 'Bandeja · AlCubico' : 'Mi cuenta · AlCubico';
  }, [admin]);

  useEffect(() => {
    let cancelled = false;
    // El cliente solo solicita su proyección; la bandeja pide todos los casos.
    // Sin ruta de muestra: si la API no responde, se muestra el error (sin
    // reemplazar los datos por registros locales ficticios).
    if (admin) {
      void loadCases().then((items) => {
        if (cancelled) return;
        setAdminDbDown(items === null);
        setCases(items);
      });
    } else {
      void loadCliente(session.accountId!).then((data) => {
        if (cancelled) return;
        setClientDbDown(data === null);
        setAccount(data?.account ?? null);
        setLecturas(data?.lecturas ?? []);
        setCasoCliente(data?.caso ?? null);
      });
    }
    return () => { cancelled = true; };
  }, [admin, session.accountId, reload]);

  // Escrituras persistidas en PostgreSQL (recarga → siguen ahí). Si el POST
  // falla, el evento NO se muestra: no hay estado ficticio de éxito.
  const [storeError, setStoreError] = useState<string | null>(null);

  async function append(caseId: string, entry: NewClaimEvent): Promise<boolean> {
    if (readOnly) return false;
    const persist = entry.channel === 'web' && entry.actor === 'customer' && entry.kind === 'message'
      ? postMessage(caseId, entry.note)
      : entry.channel === 'web' && entry.actor === 'agent' && entry.kind === 'message'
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
    setCasoCliente((current) => current && patched(current));
    return true;
  }

  const shared = {
    mode, onMode: () => setMode(mode === 'dia' ? 'noche' : 'dia'), append,
    storeError, clearStoreError: () => setStoreError(null),
    dbDown: admin ? adminDbDown : clientDbDown, readOnly,
  };
  if (admin ? cases === null : !account && !cuentaVinculada) {
    return <main className="login-shell"><div>
      <p role="status">{shared.dbDown ? 'No se pudieron cargar los datos.' : admin ? 'Cargando la bandeja…' : 'Cargando tu cuenta…'}</p>
      {shared.dbDown && <button className="text-action" type="button" onClick={() => setReload(value => value + 1)}>Volver a intentar</button>}
    </div></main>;
  }
  const cuentaCliente = account ?? { accountId: cuentaConTelemetria, name: '', address: '', meter: '', tariff: '' };
  return admin
    ? <AdminPortal key={route} {...shared} cases={cases!} />
    : <ClientPortal account={cuentaCliente} key={route} {...shared} lecturas={lecturas} caso={casoCliente} />;
}

type PortalProps = {
  mode: 'dia' | 'noche';
  onMode: () => void;
  append: (id: string, entry: NewClaimEvent) => Promise<boolean>;
  storeError: string | null;
  clearStoreError: () => void;
  dbDown: boolean;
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

/* ---------- Portal del cliente: solo su cuenta ---------- */

type ClientTab = 'lecturas' | 'historial' | 'reclamo';

function ClientPortal({ account, mode, onMode, caso: miCaso, append, storeError, clearStoreError, dbDown, readOnly, lecturas: lecturasProp }: PortalProps & { account: AccountPayload['account']; caso: CaseItem | null; lecturas: Reading[] }) {
  const [tab, setTab] = useState<ClientTab>('lecturas');
  const telemetriaAWS = account.accountId === cuentaConTelemetria;

  const lecturas = [...lecturasProp].sort((a, b) => b.takenAt.localeCompare(a.takenAt));
  const ultima = lecturas[0];
  const anterior = lecturas[1];
  const casoLecturas = readOnly ? null : miCaso;
  const badge = readingBadge(casoLecturas?.readingState ?? (ultima?.legible ? 'validada' : 'revision'));
  const consumo = ultima?.legible && anterior?.legible && ultima.value >= anterior.value ? ultima.value - anterior.value : null;

  return (
    <div className="client-shell">
      <SkipLink target="client-main" />
      <header className="client-header">
        <div className="client-brand"><img src={`${import.meta.env.BASE_URL}marca-orilla.png`} width="100" height="40" alt="Al Cúbico" /></div>
        <div className="client-header-meta">
          <button className="icon-button" type="button" onClick={onMode} aria-label={mode === 'dia' ? 'Activar modo noche' : 'Activar modo día'}>{mode === 'dia' ? <Moon size={17} /> : <Sun size={17} />}</button>
        </div>
      </header>

      <div className="client-account-band" data-account={account.accountId}>
        <div className="client-account-id">
          <span className="client-breadcrumb">Mi cuenta</span>
          <span className="eyebrow">Cuenta de servicio</span>
          <strong className="client-account-title">Cuenta {account.accountId}</strong>
          {(account.address || account.tariff || account.meter) && telemetriaAWS && <dl className="client-facts">{[['Ubicación',account.address],['Tarifa',account.tariff],['Medidor',account.meter]].filter(([,value])=>value).map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}
          {!telemetriaAWS && <span className="client-account-detail">{account.address} · {account.tariff} · Medidor <span className="mono">{account.meter}</span></span>}
        </div>
        {!telemetriaAWS && <span className={`reading-state ${badge.role === 'warn' ? 'reading-review' : 'reading-valid'}`}>
          <span className="state-symbol">{badge.role === 'warn' ? <AlertTriangle size={13} /> : <Check size={13} />}</span>{badge.label}
        </span>}
      </div>

      <nav className="client-tabs" aria-label="Secciones de mi cuenta">
        <button type="button" className={tab === 'lecturas' ? 'client-tab client-tab-active' : 'client-tab'} aria-current={tab === 'lecturas' ? 'page' : undefined} onClick={() => setTab('lecturas')}><Gauge size={16} />Lecturas</button>
        <button type="button" className={tab === 'historial' ? 'client-tab client-tab-active' : 'client-tab'} aria-current={tab === 'historial' ? 'page' : undefined} onClick={() => setTab('historial')}><History size={16} />Historial</button>
        <button type="button" className={tab === 'reclamo' ? 'client-tab client-tab-active' : 'client-tab'} aria-current={tab === 'reclamo' ? 'page' : undefined} onClick={() => setTab('reclamo')}><MessageSquare size={16} />Mi reclamo</button>
      </nav>

      <main className="client-main" id="client-main" tabIndex={-1}>
        {telemetriaAWS && tab !== 'reclamo' ? <ClientTelemetria historial={tab === 'historial'} /> : null}
        {!telemetriaAWS && tab === 'lecturas' && !ultima ? <p>Aún no hay lecturas registradas.</p> : null}
        {!telemetriaAWS && tab === 'lecturas' && ultima ? <ClientLecturas lecturas={lecturas} caso={casoLecturas} ultima={ultima} anterior={anterior} consumo={consumo} /> : null}
        {!telemetriaAWS && tab === 'historial' ? <ClientHistorial lecturas={lecturas} /> : null}
        {tab === 'reclamo' && !miCaso ? <p role="status">{dbDown ? 'No pudimos consultar tus reclamos. Recarga la página para volver a intentar.' : 'No tienes reclamos registrados.'}</p> : null}
        {tab === 'reclamo' && miCaso ? <ClientReclamo key={miCaso.caseId} caso={miCaso} append={append} readOnly={readOnly} /> : null}
      </main>

      <footer className="client-footer">
        <span className="environment"><span className="environment-dot" />{telemetriaAWS ? 'Cuenta de demostración · AWS' : dbDown ? 'Datos de cuenta no disponibles' : 'Portal cliente'}</span>
        <span>{storeError ? `Aviso: ${storeError}` : miCaso ? 'Los mensajes se guardan en tu caso.' : 'Portal de consulta del medidor.'}</span>
        {storeError ? <button type="button" className="text-action" onClick={clearStoreError}>Cerrar aviso</button> : null}
      </footer>
    </div>
  );
}

function ClientLecturas({ lecturas, caso, ultima, anterior, consumo }: {
  lecturas: Reading[]; caso: CaseItem | null; ultima: Reading; anterior: Reading | undefined; consumo: number | null;
}) {
  const bloqueo = caso?.billingBlocked ?? !ultima.legible;
  return (
    <div className="client-stack">
      <section className="detail-section reading-card" data-reading={ultima.readingId} aria-labelledby="rc-title">
        <div className="section-title"><div><p className="eyebrow">Último ciclo observado</p><h1 id="rc-title">Lecturas del medidor</h1></div></div>
        <div className="reading-comparison">
          <div><span>Anterior</span><strong className="mono">{anterior ? `${formatM3(anterior.value)} m³` : 'Sin lectura'}</strong><time>{anterior ? fechaCorta(anterior.takenAt) : ''}</time></div>
          <ArrowRight className="reading-arrow" size={16} aria-hidden="true" />
          <div><span>Actual</span><strong className="mono">{ultima.legible ? `${formatM3(ultima.value)} m³` : 'Sin lectura'}</strong><time>{ultima.legible ? fechaCorta(ultima.takenAt) : 'Evidencia ilegible'}</time></div>
        </div>
        <div className={bloqueo ? 'calculation blocked' : 'calculation'}>
          <span>{bloqueo ? <X size={14} /> : <Waves size={14} />}{bloqueo ? 'Consumo del período' : 'Consumo calculado'}</span>
          <strong>{bloqueo ? 'Pendiente de validación' : consumo !== null ? `${formatM3(consumo)} m³` : '—'}</strong>
        </div>
        <div className="evidence-line">
          <span className="evidence-icon"><Image size={16} /></span>
          <span><strong>{ultima.legible ? 'Foto asociada a la lectura' : 'Evidencia no legible'}</strong><small>La demo no incluye una foto descargable</small></span>
        </div>
        {bloqueo ? <div className="human-review-note"><ShieldCheck size={15} /><span>Tu lectura necesita revisión. AlCubico no estima el dígito ni cobra este período hasta validar la evidencia.</span></div> : null}
      </section>

      <section className="detail-section" aria-labelledby="hb-title">
        <div className="section-title"><div><p className="eyebrow">Historial reciente</p><h2 id="hb-title">Últimas lecturas</h2></div></div>
        <table className="client-table">
          <caption className="sr-only">Lecturas de tu cuenta</caption>
          <thead><tr><th scope="col">Período</th><th scope="col">Lectura</th><th scope="col">Evidencia</th><th scope="col">Estado</th></tr></thead>
          <tbody>
            {lecturas.map((r) => {
              const b = r.legible ? readingBadge('validada') : readingBadge('revision');
              return (
                <tr key={r.readingId} data-reading={r.readingId}>
                  <td><time dateTime={r.takenAt}>{fechaCorta(r.takenAt)}</time></td>
                  <td className="mono">{r.legible ? `${formatM3(r.value)} m³` : 'Sin lectura'}</td>
                  <td>{r.legible ? 'Legible' : 'Ilegible'}</td>
                  <td><span className={`inline-state ${b.role === 'warn' ? 'state-warn' : 'state-good'}`}>{b.label}</span></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
    </div>
  );
}

function ClientHistorial({ lecturas }: { lecturas: Reading[] }) {
  return (
    <div className="client-stack">
      <section className="detail-section" aria-labelledby="hist-title">
        <div className="section-title"><div><p className="eyebrow">Registro de la cuenta</p><h1 id="hist-title">Historial de lecturas</h1></div></div>
        <table className="client-table">
          <caption className="sr-only">Historial de lecturas de tu cuenta</caption>
          <thead><tr><th scope="col">Fecha</th><th scope="col">Lectura</th><th scope="col">Consumo</th><th scope="col">Evidencia</th></tr></thead>
          <tbody>
            {lecturas.map((r, i) => {
              const prev = lecturas[i + 1];
              const consumo = r.legible && prev && prev.legible ? r.value - prev.value : null;
              return (
                <tr key={r.readingId} data-reading={r.readingId}>
                  <td><time dateTime={r.takenAt}>{fechaCorta(r.takenAt)}</time></td>
                  <td className="mono">{r.legible ? `${formatM3(r.value)} m³` : 'Sin lectura'}</td>
                  <td className="mono">{consumo !== null ? `${formatM3(consumo)} m³` : '—'}</td>
                  <td>{r.legible ? 'Legible' : 'Ilegible'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
      <section className="detail-section evidence-note">
        <p className="eyebrow">Trazabilidad</p>
        <p className="section-p">El historial distingue lecturas verificadas y capturas ilegibles. No se muestra un consumo calculado a partir de una captura ilegible.</p>
      </section>
    </div>
  );
}

function ClientReclamo({ caso, append, readOnly }: { caso: CaseItem; append: PortalProps['append']; readOnly: boolean }) {
  const [texto, setTexto] = useState('');
  const [notice, setNotice] = useState('');

  const [pending, setPending] = useState(false);

  async function enviar(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = texto.trim();
    if (!text || readOnly || pending) return;
    setPending(true);
    setNotice('');
    if (await append(caso.caseId, { channel: 'web', actor: 'customer', kind: 'message', note: text })) {
      setTexto('');
      setNotice('Mensaje guardado en el reclamo.');
    } else {
      setNotice('No se pudo guardar el mensaje.');
    }
    setPending(false);
  }

  return (
    <div className="client-stack">
      <section className="detail-section" aria-labelledby="claim-title">
        <div className="section-title"><div><p className="eyebrow">Caso <span className="mono">{caso.caseId}</span></p><h1 id="claim-title">{caso.subject}</h1></div><span className={`state-pill ${caso.status === 'open' ? 'pill-warning' : 'pill-good'}`}>{statusLabel[caso.status]}</span></div>
        {caso.billingBlocked ? <div className="conversation-context"><span className="context-icon"><AlertTriangle size={15} /></span><span><strong>Cargo detenido</strong><small>No se emite cobro de este período mientras la evidencia esté en revisión.</small></span></div> : null}
        <ol className="claim-timeline" data-case={caso.caseId}>
          {portalMessages(caso).map((e) => (
            <li key={e.id} className={`claim-event claim-${e.actor}`}>
              <div className="claim-meta"><strong>{e.actor === 'customer' ? 'Tú' : e.actor === 'agent' ? 'Atención' : 'Sistema'}</strong><span>{channelLabel[e.channel]}</span><EventTime at={e.at} /></div>
              <p>{e.note}</p>
            </li>
          ))}
        </ol>
        {!readOnly ? <form className="claim-composer" onSubmit={enviar}>
          <label className="sr-only" htmlFor="claim-input">Escribir un mensaje en el reclamo</label>
          <textarea maxLength={1000} id="claim-input" readOnly={pending} value={texto} onChange={(e) => setTexto(e.target.value)} placeholder="Escribe el detalle de tu reclamo" rows={2} />
          <div className="composer-footer">
            <span className="composer-channel"><MessageSquare size={14} />Se agrega al historial del caso</span>
            <button className="send-button" type="submit" disabled={!texto.trim() || pending}><Send size={15} /><span>Agregar al reclamo</span></button>
          </div>
        </form> : null}
        <p role="status" className="form-status">{notice}</p>
      </section>
    </div>
  );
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

function AdminPortal({ mode, onMode, cases, append, storeError, clearStoreError, readOnly }: PortalProps & { cases: CaseItem[] }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<AdminFilter>('review');
  const [panel, setPanel] = useState<AdminPanel>('lista');
  const focusTarget = useRef<string | null>(null);
  const query = search.trim().toLocaleLowerCase('es-CL');
  const visibleCases = cases.filter((item) => {
    if (filter === 'review' && !caseReview(item)) return false;
    if (filter === 'open' && item.status === 'resolved') return false;
    return `${item.subject} ${item.caseId} ${item.accountId} ${item.address}`.toLocaleLowerCase('es-CL').includes(query);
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
      <SkipLink target="admin-main" />
      <header className="admin-topbar">
        <div className="admin-topbar-inner">
          <div className="admin-brand"><span className="brand-mark"><Droplets size={16} strokeWidth={1.5} aria-hidden="true" /></span><strong>AlCubico</strong><span className="brand-divider" aria-hidden="true">/</span><span className="admin-context">Bandeja</span></div>
          <div className="admin-topbar-actions">
            <button className="icon-button" type="button" onClick={onMode} aria-label={mode === 'dia' ? 'Activar modo noche' : 'Activar modo día'}>{mode === 'dia' ? <Moon size={16} strokeWidth={1.5} aria-hidden="true" /> : <Sun size={16} strokeWidth={1.5} aria-hidden="true" />}</button>
          </div>
        </div>
      </header>
      <main className="admin-main" id="admin-main" tabIndex={-1}>
        {storeError ? <div className="admin-alert" role="alert"><span>{storeError}</span><button className="icon-button" type="button" onClick={clearStoreError} aria-label="Cerrar aviso"><X size={16} strokeWidth={1.5} aria-hidden="true" /></button></div> : null}
        <div className="meson" data-panel={panel}>
          <section className="meson-lista" aria-labelledby="queue-title">
            <div className="meson-list-head">
              <h1 id="queue-title" tabIndex={-1}>Bandeja</h1>
            </div>
            <label className="meson-search">
              <Search size={16} strokeWidth={1.5} aria-hidden="true" />
              <span className="sr-only">Buscar cuenta o reclamo</span>
              <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Buscar cuenta o reclamo" />
            </label>
            <div className="admin-filters" role="group" aria-label="Filtrar casos">
              {adminFilters.map(({ value, label }) => <button key={value} type="button" aria-pressed={filter === value} onClick={() => setFilter(value)}>{label}</button>)}
            </div>
            <div className="meson-list-scroll">
              {visibleCases.length ? <ul className="admin-case-list" aria-label="Casos de la bandeja">
                {visibleCases.map((item) => {
                  const review = caseReview(item);
                  const latest = portalMessages(item).at(-1);
                  const active = selected?.caseId === item.caseId;
                  return <li key={item.caseId}>
                    <button id={`admin-row-${item.caseId}`} className={`admin-case-row${active ? ' row-active' : ''}`} type="button" aria-current={active ? 'true' : undefined} onClick={() => openCase(item.caseId)}>
                      <span className="row-top"><strong>{item.subject}</strong>{latest ? <time dateTime={latest.at}>{horaCorta(latest.at)}</time> : null}</span>
                      <span className="row-preview">{latest?.note ?? 'Sin mensajes del portal'}</span>
                      <span className="row-meta"><span className="mono">{item.accountId}</span>{item.address ? ` · ${item.address}` : ''}</span>
                      <span className="row-tags"><span className={`row-state${review ? ' row-state-warn' : ''}`}>{review ? 'Por revisar' : statusLabel[item.status]}</span></span>
                    </button>
                  </li>;
                })}
              </ul> : <div className="meson-empty">{!cases.length ? 'No hay casos registrados' : query ? 'No hay coincidencias con esta búsqueda' : filter === 'review' ? 'No hay lecturas ni cargos por revisar' : 'No hay casos con este filtro'}</div>}
            </div>
            <p className="meson-list-foot admin-meta" role="status">{visibleCases.length} de {cases.length} casos</p>
          </section>

          <section className="meson-hilo" aria-labelledby={selected ? 'admin-case-title' : 'hilo-empty-title'}>
            {selected
              ? <AdminCaseDetail key={selected.caseId} item={selected} append={append} readOnly={readOnly} onBack={backToLista} onOpenFicha={openFicha} />
              : <div className="panel-empty"><h2 id="hilo-empty-title">Selecciona un caso</h2><p className="admin-meta">El hilo del caso se abre aquí.</p></div>}
          </section>

          <aside className="meson-ficha" aria-labelledby={selected ? 'admin-ficha-title' : 'ficha-empty-title'}>
            {selected
              ? <AdminCaseFicha key={selected.caseId} item={selected} append={append} readOnly={readOnly} onBack={backFromFicha} />
              : <div className="panel-empty"><h2 id="ficha-empty-title">Ficha del caso</h2><p className="admin-meta">La ficha del caso seleccionado se muestra aquí.</p></div>}
          </aside>
        </div>
      </main>
    </div>
  );
}

/* ---- Centro: la conversación del caso en un único hilo ---- */

function AdminCaseDetail({ item, append, readOnly, onBack, onOpenFicha }: {
  item: CaseItem;
  append: PortalProps['append'];
  readOnly: boolean;
  onBack: () => void;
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
        <button id="ver-ficha" className="meson-ficha-btn" type="button" onClick={onOpenFicha} aria-label={`Ver la ficha del caso ${item.caseId}`}><ClipboardList size={15} strokeWidth={1.5} aria-hidden="true" /><span>Ficha</span></button>
      </div>
      <p className="meson-traffic admin-meta">{waFailed ? 'No se pudo actualizar WhatsApp · ' : ''}{voiceFailed ? 'No se pudieron actualizar las llamadas' : voice?.enabled ? `Voz SIP · ${voice.calls.length} llamadas vinculadas (últimas 10)` : 'Sin llamadas vinculadas'} </p>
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
        </ol> : <p className="admin-meta hilo-empty-events">Todavía no hay conversaciones vinculadas a este caso.</p>}
      </div>
      {!readOnly && <div className="admin-reply">
        {!composing ? <button ref={replyButton} className="admin-secondary" type="button" onClick={toggleReply}>Redactar respuesta</button> : <form onSubmit={saveReply}>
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
  // La API usa cero cuando falta una lectura anterior legible.
  const consumption = review || blocked || current === null || previous === 0 ? null : current - previous;
  const badge = current === null && !review ? null : readingBadge(item.readingState);

  return (
    <>
      <div className="ficha-head">
        <button className="meson-back" type="button" onClick={onBack} aria-label="Volver al hilo"><ArrowLeft size={16} strokeWidth={1.5} aria-hidden="true" /><span>Hilo</span></button>
        <div className="ficha-title">
          <h2 id="admin-ficha-title" tabIndex={-1}>Ficha del caso</h2>
          <p className="admin-meta mono">{item.caseId}</p>
        </div>
      </div>
      <div className="ficha-scroll">
        <section className="detail-section" aria-labelledby="ficha-case-title">
          <div className="section-title"><h3 id="ficha-case-title">Datos del caso</h3><span className={`state-pill ${item.status === 'open' ? 'pill-warning' : 'pill-good'}`}>{statusLabel[item.status]}</span></div>
          <dl className="ficha-kv">
            <div><dt>Cuenta</dt><dd className="mono">{item.accountId}</dd></div>
            <div><dt>Dirección</dt><dd>{item.address || '—'}</dd></div>
            <div><dt>Reclamo</dt><dd>{item.subject}</dd></div>
          </dl>
        </section>
        <section className="detail-section" aria-labelledby="ficha-reading-title">
          <div className="section-title"><h3 id="ficha-reading-title">Lectura del medidor</h3>{badge && <span className={`reading-state ${badge.role === 'warn' ? 'reading-review' : 'reading-valid'}`}><span className="state-symbol">{badge.role === 'warn' ? <AlertTriangle size={13} /> : <Check size={13} />}</span>{badge.label}</span>}</div>
          <div className="reading-comparison">
            <div><span>Anterior</span><strong className={previous === 0 ? undefined : 'mono'}>{previous === 0 ? 'Sin dato confirmado' : `${formatM3(previous)} m³`}</strong></div>
            <ArrowRight className="reading-arrow" size={16} aria-hidden="true" />
            <div><span>Actual</span><strong className={current === null ? '' : 'mono'}>{current === null ? 'Sin lectura' : `${formatM3(current)} m³`}</strong></div>
          </div>
          <div className={consumption === null ? 'calculation blocked' : 'calculation'}>
            <span>{consumption === null ? <X size={14} /> : <Waves size={14} />}{consumption === null ? 'Consumo del período' : 'Consumo calculado'}</span>
            <strong>{consumption === null ? (blocked || review ? 'Pendiente de validación' : 'Sin datos suficientes') : `${formatM3(consumption)} m³`}</strong>
          </div>
          <div className="evidence-line">
            <span className="evidence-icon"><Image size={16} /></span>
            <span><strong>Evidencia</strong><small>Sin archivo disponible en la bandeja</small></span>
          </div>
          {blocked ? <div className="human-review-note"><ShieldCheck size={15} /><span>Cargo detenido hasta validar la evidencia. No se estima el dígito faltante.</span></div> : null}
        </section>
        <EnviosCaso caseId={item.caseId} />
        <section className="detail-section" aria-labelledby="ficha-action-title">
          <div className="section-title"><h3 id="ficha-action-title" tabIndex={-1}>Siguiente acción</h3></div>
          <dl className="ficha-kv">
            <div><dt>Cargo del período</dt><dd>{blocked ? 'Detenido' : 'Sin bloqueo'}</dd></div>
            <div><dt>Relectura</dt><dd>{requested ? 'Solicitud interna registrada' : 'Sin solicitud registrada'}</dd></div>
          </dl>
          <p className="section-p">{caseNextStep(item)}</p>
          {blocked && !requested && !readOnly ? <button className="admin-secondary ficha-action" type="button" disabled={requestState !== 'idle'} onClick={async () => {
            setRequestState('pending');
            const saved = await append(item.caseId, { channel: 'internal', actor: 'agent', kind: 'note', note: 'Solicitud de relectura' });
            setRequestState(saved ? 'saved' : 'idle');
            if (saved && document.activeElement?.id === 'admin-rereading') document.getElementById('ficha-action-title')?.focus();
          }} id="admin-rereading">{requestState === 'pending' ? 'Registrando solicitud…' : requestState === 'saved' ? 'Solicitud interna registrada' : 'Registrar solicitud interna de relectura'}</button> : null}
        </section>
      </div>
    </>
  );
}

createRoot(document.getElementById('root')!).render(<Access>{session => <App session={session} />}</Access>);
