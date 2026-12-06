import { Access, type Session } from './Access';
import './access.css';
import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  AlertTriangle, ArrowLeft, ArrowRight, Check, ClipboardList, Droplets, Gauge, History,
  Image, Menu, MessageSquare, Moon, Phone, Send, ShieldCheck, Sun, Waves, X,
} from 'lucide-react';
import './app.css';
import './meson-polish.css';
import {
  channelLabel, cliente, clientTimeline, fechaCorta, formatM3, horaCorta, horaCortaDeTiempo,
  lecturasCliente, loadCases, loadCliente, postMessage, postReply,
  postRereading, readingBadge, sampleCase, sortEvents, statusLabel,
  type AccountPayload, type CaseItem, type ClaimEvent, type NewClaimEvent, type Reading, type SipTranscript,
} from './data';

const clientPath = '#/cliente';
const adminPath = '#/admin';
const clientSamplePath = '#/cliente/muestra';
const adminSamplePath = '#/admin/muestra';
const sampleCases = [sampleCase];

function readRoute() {
  const hash = window.location.hash;
  return hash === adminPath || hash === adminSamplePath || hash === clientSamplePath ? hash : clientPath;
}

function App({ session }: { session: Session }) {
  const [route, setRoute] = useState(readRoute);
  const admin = session.role === 'admin';
  const sample = route === clientSamplePath || route === adminSamplePath;
  const [cases, setCases] = useState<CaseItem[] | null>(null);
  const [casoCliente, setCasoCliente] = useState<CaseItem | null>(null);
  const [account, setAccount] = useState<AccountPayload['account'] | null>(null);
  const [lecturas, setLecturas] = useState<Reading[]>([]);
  const [adminDbDown, setAdminDbDown] = useState(false);
  const [clientDbDown, setClientDbDown] = useState(false);
  const readOnly = sample || (admin ? !cases?.length : !casoCliente);
  const [mode, setMode] = useState<'dia' | 'noche'>(() => {
    let saved: string | null = null;
    try { saved = localStorage.getItem('alcubico-mode'); } catch { /* Storage may be blocked. */ }
    if (saved === 'dia' || saved === 'noche') return saved;
    return typeof window.matchMedia !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'noche' : 'dia';
  });

  useEffect(() => {
    document.documentElement.dataset.mode = mode;
    try { localStorage.setItem('alcubico-mode', mode); } catch { /* Theme still works in memory. */ }
  }, [mode]);

  useEffect(() => {
    const onHash = () => setRoute(readRoute());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    document.title = admin ? 'Bandeja · AlCubico' : 'Mi cuenta · AlCubico';
  }, [admin]);

  useEffect(() => {
    if (sample) return;
    let cancelled = false;
    // El cliente solo solicita su proyección; la muestra no consulta la API.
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
  }, [admin, sample, session.accountId]);

  // Escrituras persistidas en PostgreSQL (recarga → siguen ahí). Si el POST
  // falla, el evento NO se muestra: no hay estado ficticio de éxito.
  const [storeError, setStoreError] = useState<string | null>(null);

  function append(caseId: string, entry: NewClaimEvent) {
    if (readOnly || caseId === sampleCase.caseId) return;
    const persist = entry.channel === 'web' && entry.actor === 'customer' && entry.kind === 'message'
      ? postMessage(caseId, entry.note)
      : entry.channel === 'web' && entry.actor === 'agent' && entry.kind === 'message'
        ? postReply(caseId, entry.note)
        : entry.channel === 'internal' && entry.actor === 'agent' && entry.kind === 'note'
          ? postRereading(caseId)
          : null;
    if (persist === null) {
      // Canal/actor no persistible en la demo (solo lectura).
      setStoreError('La demo no pudo guardar el cambio en la base.');
      return;
    }
    void persist.then((out) => {
      if (out === true) {
        // Relectura solicitada: el evento es interno (no vuelve al cliente);
        // re-hidratamos la bandeja desde la base para reflejarlo.
        loadCases().then((items) => { if (items && items.length) setCases(items); });
        return;
      }
      if (!out) {
        setStoreError('La demo no pudo guardar el mensaje en la base.');
        return;
      }
      const event = out;
      const patched = (item: CaseItem): CaseItem => item.caseId === caseId
        ? { ...item, status: entry.kind === 'note' ? 'in_progress' : item.status, events: [...item.events, event] }
        : item;
      setCases((current) => current && current.map(patched));
      setCasoCliente((current) => current && patched(current));
    });
  }

  const shared = {
    mode, onMode: () => setMode(mode === 'dia' ? 'noche' : 'dia'), append,
    storeError: sample ? null : storeError, clearStoreError: () => setStoreError(null),
    dbDown: !sample && (admin ? adminDbDown : clientDbDown), sample, readOnly,
  };
  if (!sample && (admin ? !cases?.length : !account)) return <main className="login-shell"><p>{shared.dbDown ? 'No se pudieron cargar los datos de tu cuenta.' : admin && cases ? 'No hay casos registrados.' : 'Cargando tu cuenta…'}</p></main>;
  return admin
    ? <AdminPortal key={route} {...shared} cases={sample ? sampleCases : cases!} />
    : <ClientPortal account={sample ? cliente : account!} key={route} {...shared} lecturas={sample ? lecturasCliente : lecturas} caso={sample ? sampleCase : casoCliente} />;
}

type PortalProps = {
  mode: 'dia' | 'noche';
  onMode: () => void;
  append: (id: string, entry: NewClaimEvent) => void;
  storeError: string | null;
  clearStoreError: () => void;
  dbDown: boolean;
  sample: boolean;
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

function Transcript({ event }: { event: SipTranscript }) {
  return <>
    <div className="transcript-meta"><Phone size={14} aria-hidden="true" /><strong>Transcripción SIP sintética</strong><EventTime at={event.at} /></div>
    <ol className="transcript-turns" aria-label="Turnos de la llamada">
      {event.turns.map(({ speaker, offsetSeconds, text }) => (
        <li key={offsetSeconds}>
          <div className="transcript-meta"><span className="mono">+{Math.floor(offsetSeconds / 60)}:{String(offsetSeconds % 60).padStart(2, '0')}</span><strong>{speaker === 'customer' ? 'Cliente' : 'Operadora'}</strong></div>
          <p>{text}</p>
        </li>
      ))}
    </ol>
  </>;
}

/* ---------- Portal del cliente: solo su cuenta ---------- */

type ClientTab = 'lecturas' | 'historial' | 'reclamo';

function ClientPortal({ account, mode, onMode, caso: miCaso, append, storeError, clearStoreError, dbDown, sample, readOnly, lecturas: lecturasProp }: PortalProps & { account: AccountPayload['account']; caso: CaseItem | null; lecturas: Reading[] }) {
  const [tab, setTab] = useState<ClientTab>(sample ? 'reclamo' : 'lecturas');

  const lecturas = [...lecturasProp].sort((a, b) => b.takenAt.localeCompare(a.takenAt));
  const ultima = lecturas[0];
  const anterior = lecturas[1];
  const casoLecturas = readOnly && !sample ? null : miCaso;
  const badge = readingBadge(casoLecturas?.readingState ?? (ultima?.legible ? 'validada' : 'revision'));
  const consumo = ultima?.legible && anterior ? ultima.value - anterior.value : null;

  return (
    <div className="client-shell">
      <SkipLink target="client-main" />
      <header className="client-header">
        <div className="client-brand"><span className="brand-mark"><Droplets size={17} strokeWidth={2} /></span><strong>AlCubico</strong><span className="brand-divider" aria-hidden="true">/</span><span className="client-context">Mi cuenta</span></div>
        <div className="client-header-meta">
          <span className="environment"><span className="environment-dot" />{sample ? 'Muestra · solo lectura' : dbDown ? 'Base demo no disponible' : 'Datos sintéticos'}</span>
          <button className="icon-button" type="button" onClick={onMode} aria-label={mode === 'dia' ? 'Activar modo noche' : 'Activar modo día'}>{mode === 'dia' ? <Moon size={17} /> : <Sun size={17} />}</button>
        </div>
      </header>

      <div className="client-account-band" data-account={account.accountId}>
        <div className="client-account-id">
          <span className="eyebrow">Cuenta de servicio</span>
          <strong className="mono">{account.accountId}</strong>
          <span className="client-account-detail">{account.address} · {account.tariff} · Medidor <span className="mono">{account.meter}</span></span>
        </div>
        <span className={`reading-state ${badge.role === 'warn' ? 'reading-review' : 'reading-valid'}`}>
          <span className="state-symbol">{badge.role === 'warn' ? <AlertTriangle size={13} /> : <Check size={13} />}</span>{badge.label}
        </span>
      </div>

      <nav className="client-tabs" aria-label="Secciones de mi cuenta">
        <button type="button" className={tab === 'lecturas' ? 'client-tab client-tab-active' : 'client-tab'} aria-current={tab === 'lecturas' ? 'page' : undefined} onClick={() => setTab('lecturas')}><Gauge size={16} />Lecturas</button>
        <button type="button" className={tab === 'historial' ? 'client-tab client-tab-active' : 'client-tab'} aria-current={tab === 'historial' ? 'page' : undefined} onClick={() => setTab('historial')}><History size={16} />Historial</button>
        <button type="button" className={tab === 'reclamo' ? 'client-tab client-tab-active' : 'client-tab'} aria-current={tab === 'reclamo' ? 'page' : undefined} onClick={() => setTab('reclamo')}><MessageSquare size={16} />Mi reclamo</button>
      </nav>

      <main className="client-main" id="client-main" tabIndex={-1}>
        {tab === 'lecturas' && !ultima ? <p>Aún no hay lecturas registradas.</p> : null}
        {tab === 'lecturas' && ultima ? <ClientLecturas lecturas={lecturas} caso={casoLecturas} ultima={ultima} anterior={anterior} consumo={consumo} /> : null}
        {tab === 'historial' ? <ClientHistorial lecturas={lecturas} /> : null}
        {tab === 'reclamo' && !miCaso ? <p>No tienes reclamos registrados.</p> : null}
        {tab === 'reclamo' && miCaso ? <ClientReclamo key={miCaso.caseId} caso={miCaso} append={append} readOnly={readOnly} /> : null}
      </main>

      <footer className="client-footer">
        <span>{storeError
          ? `Aviso: ${storeError}`
          : readOnly ? 'Caso de muestra sin conexión a los canales.' : 'Los mensajes se guardan en tu caso.'}</span>
        {storeError ? <button type="button" className="text-action" onClick={clearStoreError}>Cerrar aviso</button> : null}
        <a className="text-action" href={sample ? clientPath : clientSamplePath}>{sample ? 'Salir de la muestra' : 'Ver muestra WhatsApp + SIP'}</a>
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

  function enviar(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = texto.trim();
    if (!text || readOnly) return;
    append(caso.caseId, { channel: 'web', actor: 'customer', kind: 'message', note: text });
    setTexto('');
    setNotice('Mensaje guardado en la base de la demo. No se envió a ningún servicio.');
  }

  return (
    <div className="client-stack">
      <section className="detail-section" aria-labelledby="claim-title">
        <div className="section-title"><div><p className="eyebrow">Caso <span className="mono">{caso.caseId}</span></p><h1 id="claim-title">{caso.subject}</h1></div><span className={`state-pill ${caso.status === 'open' ? 'pill-warning' : 'pill-good'}`}>{statusLabel[caso.status]}</span></div>
        {readOnly ? <p className="sample-notice">Caso sintético de solo lectura. No se guardan cambios ni se envían mensajes.</p> : null}
        {caso.billingBlocked ? <div className="conversation-context"><span className="context-icon"><AlertTriangle size={15} /></span><span><strong>Cargo detenido</strong><small>No se emite cobro de este período mientras la evidencia esté en revisión.</small></span></div> : null}
        <ol className="claim-timeline" data-case={caso.caseId}>
          {clientTimeline(caso.events).map((e) => e.kind === 'transcript' ? (
            <li key={e.id} className="claim-event transcript"><Transcript event={e} /></li>
          ) : (
            <li key={e.id} className={`claim-event claim-${e.actor}`}>
              <div className="claim-meta"><strong>{e.actor === 'customer' ? 'Tú' : e.actor === 'agent' ? 'Atención' : 'Sistema'}</strong><span>{channelLabel[e.channel]}</span><EventTime at={e.at} /></div>
              <p>{e.note}</p>
            </li>
          ))}
        </ol>
        {!readOnly ? <form className="claim-composer" onSubmit={enviar}>
          <label className="sr-only" htmlFor="claim-input">Escribir un mensaje en el reclamo</label>
          <textarea maxLength={1000} id="claim-input" value={texto} onChange={(e) => setTexto(e.target.value)} placeholder="Escribe el detalle de tu reclamo" rows={2} />
          <div className="composer-footer">
            <span className="composer-channel"><MessageSquare size={14} />Se agrega al historial del caso</span>
            <button className="send-button" type="submit" disabled={!texto.trim()}><Send size={15} /><span>Agregar al reclamo</span></button>
          </div>
        </form> : null}
        <p role="status" className="form-status">{notice}</p>
      </section>
    </div>
  );
}

/* ---------- Portal del administrador: control de lecturas ---------- */

type AdminFilter = 'review' | 'open' | 'all';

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
    && event.actor === 'agent' && /^Solicitud de relectura\b/i.test(event.note));
}

function caseNextStep(item: CaseItem) {
  if (caseReview(item)) return rereadingRequested(item) ? 'Dar seguimiento a la relectura' : 'Revisar la evidencia';
  return item.status === 'resolved' ? 'Sin acción pendiente' : 'Revisar el hilo del reclamo';
}

function AdminPortal({ mode, onMode, cases, append, storeError, clearStoreError, sample, readOnly }: PortalProps & { cases: CaseItem[] }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<AdminFilter>('review');
  const focusTarget = useRef<string | null>(null);
  const selected = cases.find((item) => item.caseId === selectedId);
  const query = search.trim().toLocaleLowerCase('es-CL');
  const visibleCases = cases.filter((item) => {
    if (filter === 'review' && !caseReview(item)) return false;
    if (filter === 'open' && item.status === 'resolved') return false;
    return `${item.subject} ${item.caseId} ${item.accountId} ${item.address}`.toLocaleLowerCase('es-CL').includes(query);
  });

  useEffect(() => {
    const target = focusTarget.current;
    if (!target) return;
    focusTarget.current = null;
    (document.getElementById(target) ?? document.getElementById('queue-title'))?.focus();
  }, [selectedId]);

  function openCase(id: string) {
    clearStoreError();
    focusTarget.current = 'admin-case-title';
    setSelectedId(id);
  }

  function returnToQueue() {
    clearStoreError();
    focusTarget.current = `admin-row-${selectedId}`;
    setSelectedId(null);
  }

  return (
    <div className="admin-shell">
      <SkipLink target="admin-main" />
      <header className="admin-topbar">
        <div className="admin-topbar-inner">
          <div className="admin-brand"><span className="brand-mark"><Droplets size={16} strokeWidth={1.5} aria-hidden="true" /></span><strong>AlCubico</strong></div>
          <div className="admin-topbar-actions">
            <a href={sample ? adminPath : adminSamplePath} title={sample ? undefined : 'Muestra WhatsApp + SIP'}>{sample ? 'Salir de la muestra' : 'Ver muestra'}</a>
            <button className="icon-button" type="button" onClick={onMode} aria-label={mode === 'dia' ? 'Activar modo noche' : 'Activar modo día'}>{mode === 'dia' ? <Moon size={16} strokeWidth={1.5} aria-hidden="true" /> : <Sun size={16} strokeWidth={1.5} aria-hidden="true" />}</button>
          </div>
        </div>
      </header>
      <main className="admin-main" id="admin-main" tabIndex={-1}>
        {storeError ? <div className="admin-alert" role="alert"><span>{storeError}</span><button className="icon-button" type="button" onClick={clearStoreError} aria-label="Cerrar aviso"><X size={16} strokeWidth={1.5} aria-hidden="true" /></button></div> : null}
        {selected ? <AdminCaseDetail key={selected.caseId} item={selected} append={append} readOnly={readOnly} storeError={storeError} clearStoreError={clearStoreError} onBack={returnToQueue} /> : (
          <section aria-labelledby="queue-title">
            <div className="admin-intro">
              <h1 id="queue-title" tabIndex={-1}>Control de lecturas</h1>
              <p>{sample ? 'Muestra de solo lectura · WhatsApp y SIP simulados' : 'Datos de demo · sin envíos externos'}</p>
            </div>
            <div className="admin-controls">
              <div className="admin-filters" role="group" aria-label="Filtrar casos">
                {adminFilters.map(({ value, label }) => <button key={value} type="button" aria-pressed={filter === value} onClick={() => setFilter(value)}>{label}</button>)}
              </div>
              <label className="admin-search"><span className="sr-only">Buscar cuenta o reclamo</span><input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Buscar cuenta o reclamo" /></label>
            </div>
            <div className="admin-queue">
              {visibleCases.length ? <>
                <div className="admin-columns" aria-hidden="true"><span>Caso</span><span>Motivo</span><span>Siguiente paso</span></div>
                <ul className="admin-case-list" aria-label="Casos">
                  {visibleCases.map((item) => {
                    const review = caseReview(item);
                    const latest = sortEvents(item.events).at(-1);
                    return <li key={item.caseId}>
                      <button id={`admin-row-${item.caseId}`} className="admin-case-row" type="button" onClick={() => openCase(item.caseId)}>
                        <span className="admin-cell"><strong>{item.subject}</strong><span className="admin-meta"><span className="mono">{item.accountId}</span>{item.address ? ` · ${item.address}` : ''}</span></span>
                        <span className="admin-cell">
                          <span className={review ? 'admin-warning' : undefined}>{item.readingState === 'revision' ? 'Lectura en revisión' : item.billingBlocked ? 'Cargo detenido' : 'Lectura validada'}</span>
                          <span className="admin-meta">{item.readingState === 'revision' && item.billingBlocked ? 'Cargo detenido' : statusLabel[item.status]}</span>
                        </span>
                        <span className="admin-cell admin-next"><span className="sr-only">Siguiente paso: </span><span>{caseNextStep(item)}</span>{latest ? <time className="admin-meta" dateTime={latest.at}>{horaCorta(latest.at)}</time> : null}</span>
                        <ArrowRight size={16} strokeWidth={1.5} aria-hidden="true" />
                      </button>
                    </li>;
                  })}
                </ul>
              </> : <div className="admin-empty">{query ? 'No hay coincidencias con esta búsqueda' : filter === 'review' ? 'No hay lecturas ni cargos por revisar' : 'No hay casos con este filtro'}</div>}
            </div>
            <p className="admin-count admin-meta" role="status">{visibleCases.length} de {cases.length} casos</p>
          </section>
        )}
      </main>
    </div>
  );
}

function AdminCaseDetail({ item, append, readOnly, storeError, clearStoreError, onBack }: {
  item: CaseItem;
  append: PortalProps['append'];
  readOnly: boolean;
  storeError: string | null;
  clearStoreError: () => void;
  onBack: () => void;
}) {
  const [composing, setComposing] = useState(false);
  const [reply, setReply] = useState('');
  const [pending, setPending] = useState<{ note: string; ids: Set<string> } | null>(null);
  const [saved, setSaved] = useState(false);
  const replyInput = useRef<HTMLTextAreaElement>(null);
  const replyButton = useRef<HTMLButtonElement>(null);
  const restoreReplyFocus = useRef(false);
  const events = sortEvents(item.events);
  const { current, previous } = item.reading;
  const review = item.readingState === 'revision';
  const consumption = review || item.billingBlocked || current === null ? null : current - previous;
  const requested = rereadingRequested(item);

  useEffect(() => {
    if (composing) replyInput.current?.focus();
    else if (restoreReplyFocus.current) {
      restoreReplyFocus.current = false;
      replyButton.current?.focus();
    }
  }, [composing]);

  useEffect(() => {
    if (!pending) return;
    if (storeError) {
      setPending(null);
    } else if (item.events.some((event) => !pending.ids.has(event.id) && event.kind === 'message'
      && event.actor === 'agent' && event.channel === 'web' && event.note === pending.note)) {
      setPending(null);
      setReply('');
      setSaved(true);
    }
  }, [item.events, pending, storeError]);

  function sendReply(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const note = reply.trim();
    if (!note || readOnly || pending) return;
    clearStoreError();
    setSaved(false);
    setPending({ note, ids: new Set(item.events.map((entry) => entry.id)) });
    append(item.caseId, { channel: 'web', actor: 'agent', kind: 'message', note });
  }

  function toggleReply() {
    if (composing) restoreReplyFocus.current = true;
    setComposing(!composing);
  }

  return (
    <>
      <div className="admin-intro admin-detail-intro">
        <button className="admin-back" type="button" onClick={onBack}><ArrowLeft size={16} strokeWidth={1.5} aria-hidden="true" />Volver a casos</button>
        <h1 id="admin-case-title" tabIndex={-1}>{item.subject}</h1>
        <p><span className="mono">{item.accountId}</span>{item.address ? ` · ${item.address}` : ''} · <span className="mono">{item.caseId}</span></p>
        <p>{statusLabel[item.status]}{readOnly ? ' · Solo lectura' : ' · Datos de demo'}</p>
      </div>
      <div className="admin-detail">
        <section className="admin-reading" aria-labelledby="admin-reading-title">
          <h2 id="admin-reading-title" tabIndex={-1}>Lectura del medidor</h2>
          <p className={review ? 'admin-warning' : 'admin-meta'}>{review ? 'Por revisar · evidencia sin validar' : 'Validada'}</p>
          <dl className="admin-meter">
            <div><dt>Anterior</dt><dd className="mono">{formatM3(previous)} m³</dd></div>
            <div><dt>Actual</dt><dd className={current === null ? '' : 'mono'}>{current === null ? 'Sin lectura' : `${formatM3(current)} m³`}</dd></div>
            <div className="admin-consumption"><dt>Consumo del período</dt><dd className={consumption === null ? '' : 'mono'}>{consumption === null ? 'Pendiente de validación' : `${formatM3(consumption)} m³`}</dd></div>
          </dl>
          <p className="admin-meta">Sin foto adjunta en la demo</p>
          {item.billingBlocked ? <div className="admin-review">
            <p className="admin-warning">Cargo detenido</p>
            {requested ? <p role="status">Relectura solicitada en la demo</p> : !readOnly ? <button className="admin-secondary" type="button" onClick={() => {
              clearStoreError();
              append(item.caseId, { channel: 'internal', actor: 'agent', kind: 'note', note: 'Solicitud de relectura' });
              document.getElementById('admin-reading-title')?.focus();
            }}>Solicitar relectura</button> : null}
          </div> : null}
        </section>
        <section className="admin-thread" aria-labelledby="admin-thread-title">
          <h2 id="admin-thread-title">Hilo del caso</h2>
          <p className="admin-meta">WhatsApp y SIP simulados</p>
          {events.length ? <ol className="admin-events" aria-label="Historial cronológico del caso" data-case={item.caseId}>
            {events.map((entry: ClaimEvent) => <li key={entry.id} className="admin-event" data-channel={entry.channel} data-actor={entry.kind === 'transcript' ? 'call' : entry.actor}>
              {entry.kind === 'transcript' ? <Transcript event={entry} /> : <>
                <div className="admin-event-meta"><strong>{entry.actor === 'customer' ? 'Cliente' : entry.actor === 'system' ? 'Registro del sistema' : 'Atención'}</strong>{entry.actor !== 'system' || entry.channel !== 'internal' ? <span>{entry.channel === 'sip' && entry.kind === 'note' ? 'Nota de llamada SIP' : channelLabel[entry.channel]}</span> : null}<EventTime at={entry.at} /></div>
                <p>{entry.note}</p>
              </>}
            </li>)}
          </ol> : <p className="admin-meta">Este caso aún no tiene eventos</p>}
          {!readOnly && <div className="admin-reply">
            {!composing ? <button ref={replyButton} className="admin-secondary" type="button" onClick={toggleReply}>Escribir respuesta manual</button> : <form onSubmit={sendReply}>
              <label htmlFor="reply-input">Respuesta manual</label>
              <textarea ref={replyInput} id="reply-input" rows={3} maxLength={1000} readOnly={!!pending} value={reply} onChange={(event) => setReply(event.target.value)} aria-describedby="admin-reply-hint" />
              <div className="admin-reply-actions"><button className="send-button" type="submit" disabled={!reply.trim() || !!pending}>Registrar respuesta</button><button className="admin-secondary" type="button" onClick={toggleReply}>Cerrar redactor</button></div>
              <p id="admin-reply-hint" className="admin-meta">Solo se guarda en el hilo de la demo</p>
            </form>}
            <div role="status" className="admin-meta">{pending ? 'Guardando respuesta…' : saved ? 'Respuesta guardada en el hilo' : ''}</div>
          </div>}
        </section>
      </div>
    </>
  );
}

createRoot(document.getElementById('root')!).render(<Access>{session => <App session={session} />}</Access>);
