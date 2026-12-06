import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Activity, AlertTriangle, ArrowDownLeft, ArrowUpRight, Check, ChevronDown,
  CircleHelp, Droplets, FileClock, Gauge, Headset, Image, Menu, Moon, MoreHorizontal,
  Phone, Search, Send, ShieldCheck, Sun, Waves, X,
} from 'lucide-react';
import './app.css';

type Channel = 'whatsapp' | 'sip' | 'web' | 'internal';
type ReadingState = 'validada' | 'revision';
type CaseItem = {
  id: string; account: string; address: string; subject: string; status: string;
  channel: Channel; unread?: number; updated: string; preview: string; state: ReadingState;
};
type EventItem = { id: string; channel: Channel; actor: string; time: string; text: string; kind: 'message' | 'system' | 'evidence' };

const initialCases: CaseItem[] = [
  { id: 'C-202612-000001', account: 'WX-000002', address: 'Calle Falsa 456', subject: 'Lectura ilegible', status: 'En revisión', channel: 'whatsapp', unread: 1, updated: '10:42', preview: 'La foto del medidor no se ve', state: 'revision' },
  { id: 'C-202612-000004', account: 'WX-000009', address: 'Pasaje Los Aromos 182', subject: 'Consumo inusual', status: 'En seguimiento', channel: 'sip', updated: '09:18', preview: 'El índice subió más de lo habitual', state: 'validada' },
  { id: 'C-202612-000006', account: 'WX-000014', address: 'Av. Las Flores 910', subject: 'Consulta de lectura', status: 'Resuelto', channel: 'web', updated: 'Ayer', preview: '¿Qué significa la lectura del mes?', state: 'validada' },
  { id: 'C-202612-000008', account: 'WX-000021', address: 'Los Canelos 73', subject: 'Revisar medidor', status: 'Esperando visita', channel: 'whatsapp', updated: 'Ayer', preview: 'Hay reflejo en la ventana del medidor', state: 'revision' },
];

const initialEvents: Record<string, EventItem[]> = {
  'C-202612-000001': [
    { id: 'e1', channel: 'internal', actor: 'Sistema', time: '10:37', text: 'Lectura automática propuesta: 128 m³. Confianza insuficiente: reflejo sobre el último dígito. Cargo detenido hasta revisión.', kind: 'system' },
    { id: 'e2', channel: 'whatsapp', actor: 'Cliente', time: '10:39', text: 'Hola, no entiendo la lectura de este mes. La foto que me sale está borrosa.', kind: 'message' },
    { id: 'e3', channel: 'sip', actor: 'Operadora', time: '10:42', text: 'Llamada entrante. Se verificó titular y cuenta; el cliente enviará otra foto cuando tenga acceso al medidor.', kind: 'message' },
  ],
  'C-202612-000004': [
    { id: 'e4', channel: 'sip', actor: 'Operador', time: '09:18', text: 'Se explicó que el salto de consumo está marcado para inspección. No se emitió una conclusión de fuga.', kind: 'message' },
    { id: 'e5', channel: 'internal', actor: 'Sistema', time: '09:11', text: 'Lectura validada con evidencia. Variación superior al umbral informativo.', kind: 'system' },
  ],
  'C-202612-000006': [
    { id: 'e6', channel: 'web', actor: 'Cliente', time: 'Ayer', text: '¿Qué significa la lectura del mes?', kind: 'message' },
    { id: 'e7', channel: 'internal', actor: 'Sistema', time: 'Ayer', text: 'Respuesta enviada con índices, período y vínculo a evidencia.', kind: 'system' },
  ],
  'C-202612-000008': [
    { id: 'e8', channel: 'whatsapp', actor: 'Cliente', time: 'Ayer', text: 'La ventana refleja la luz y no se alcanza a ver el número.', kind: 'message' },
  ],
};

const channelLabel: Record<Channel, string> = { whatsapp: 'WhatsApp', sip: 'Voz SIP', web: 'Portal', internal: 'Sistema' };
const formatM3 = (value: number) => new Intl.NumberFormat('es-CL').format(value);

function App() {
  const [cases, setCases] = useState(initialCases);
  const [selectedId, setSelectedId] = useState(initialCases[0].id);
  const [events, setEvents] = useState(initialEvents);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'revision' | 'unread'>('all');
  const [reply, setReply] = useState('');
  const [mode, setMode] = useState<'dia' | 'noche'>('dia');
  const [notice, setNotice] = useState('');
  const [mobilePanel, setMobilePanel] = useState<'cases' | 'conversation' | 'details'>('conversation');

  const selected = cases.find((item) => item.id === selectedId) ?? cases[0];
  const timeline = events[selected.id] ?? [];
  const visibleCases = cases.filter((item) => {
    const matchesSearch = `${item.subject} ${item.account} ${item.address}`.toLocaleLowerCase('es-CL').includes(search.toLocaleLowerCase('es-CL'));
    const matchesFilter = filter === 'all' || (filter === 'revision' && item.state === 'revision') || (filter === 'unread' && Boolean(item.unread));
    return matchesSearch && matchesFilter;
  });

  function openCase(item: CaseItem) {
    setSelectedId(item.id);
    setMobilePanel('conversation');
    setCases((current) => current.map((entry) => entry.id === item.id ? { ...entry, unread: undefined } : entry));
  }

  function sendReply(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = reply.trim();
    if (!text) return;
    const newEvent: EventItem = { id: `local-${Date.now()}`, channel: 'whatsapp', actor: 'Operadora · demo', time: new Intl.DateTimeFormat('es-CL', { hour: '2-digit', minute: '2-digit' }).format(new Date()), text, kind: 'message' };
    setEvents((current) => ({ ...current, [selected.id]: [...(current[selected.id] ?? []), newEvent] }));
    setCases((current) => current.map((item) => item.id === selected.id ? { ...item, preview: text, updated: 'Ahora' } : item));
    setReply('');
    setNotice('Respuesta simulada añadida al caso. No se envió por WhatsApp.');
  }

  function switchMode() {
    const next = mode === 'dia' ? 'noche' : 'dia';
    setMode(next);
    document.documentElement.dataset.mode = next;
    localStorage.setItem('alcubico-mode', next);
  }

  React.useEffect(() => {
    const saved = localStorage.getItem('alcubico-mode');
    if (saved === 'dia' || saved === 'noche') { setMode(saved); document.documentElement.dataset.mode = saved; }
  }, []);

  return (
    <div className="app-shell">
      <aside className="rail" aria-label="Navegación principal">
        <a className="rail-brand" href="#inicio" aria-label="AlCubico, inicio"><Droplets size={20} strokeWidth={2.2} /></a>
        <nav className="rail-nav" aria-label="Secciones">
          <button className="rail-item is-active" type="button" aria-current="page" aria-label="Bandeja"><Menu size={18} /><span>Bandeja</span></button>
          <button className="rail-item" type="button" aria-label="Medidores"><Gauge size={18} /><span>Medidores</span></button>
          <button className="rail-item" type="button" aria-label="Actividad"><Activity size={18} /><span>Actividad</span></button>
        </nav>
        <div className="rail-bottom"><button className="icon-button" type="button" onClick={switchMode} aria-label={mode === 'dia' ? 'Activar modo noche' : 'Activar modo día'}>{mode === 'dia' ? <Moon size={17} /> : <Sun size={17} />}</button><span className="avatar" aria-label="Perfil de operadora">LM</span></div>
      </aside>

      <header className="topbar">
        <div className="topbar-brand"><span className="brand-mark"><Droplets size={17} /></span><strong>AlCubico</strong><span className="brand-divider" aria-hidden="true">/</span><span className="topbar-section">Atención</span></div>
        <div className="topbar-meta"><span className="environment"><span className="environment-dot" />Entorno demo</span><button className="icon-button topbar-menu" type="button" aria-label="Más opciones"><MoreHorizontal size={19} /></button></div>
      </header>

      <main className="workspace" id="inicio">
        <section className={`case-list ${mobilePanel === 'cases' ? 'mobile-visible' : ''}`} aria-labelledby="queue-title">
          <div className="panel-head queue-head"><div><p className="eyebrow">Operación de servicio</p><h1 id="queue-title">Bandeja</h1></div><button className="new-case-button" type="button" onClick={() => setNotice('Alta de caso disponible en el backend; esta pantalla usa datos demo.')} aria-label="Crear un caso nuevo">＋<span>Nuevo caso</span></button></div>
          <div className="queue-stats"><div><span className="stat-number">{cases.filter((item) => item.status !== 'Resuelto').length}</span><span className="stat-label">En curso</span></div><div><span className="stat-number stat-warn">{cases.filter((item) => item.state === 'revision').length}</span><span className="stat-label">Por revisar</span></div><div><span className="stat-number">{cases.filter((item) => item.unread).length}</span><span className="stat-label">Sin leer</span></div></div>
          <label className="search-box"><Search size={16} aria-hidden="true" /><span className="sr-only">Buscar casos</span><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Buscar cuenta o reclamo" /></label>
          <div className="filter-row" aria-label="Filtrar casos"><button type="button" className={filter === 'all' ? 'filter-chip selected' : 'filter-chip'} aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>Todos <span>{cases.length}</span></button><button type="button" className={filter === 'revision' ? 'filter-chip selected' : 'filter-chip'} aria-pressed={filter === 'revision'} onClick={() => setFilter('revision')}>Por revisar</button><button type="button" className={filter === 'unread' ? 'filter-chip selected' : 'filter-chip'} aria-pressed={filter === 'unread'} onClick={() => setFilter('unread')}>Sin leer</button></div>
          <div className="queue-list" role="list" aria-label="Casos">
            {visibleCases.map((item) => <button key={item.id} type="button" role="listitem" className={`case-row ${selected.id === item.id ? 'case-row-active' : ''}`} aria-current={selected.id === item.id ? 'true' : undefined} onClick={() => openCase(item)}>
              <span className={`case-state-dot ${item.state === 'revision' ? 'state-dot-warn' : 'state-dot-good'}`} aria-hidden="true" />
              <span className="case-row-main"><span className="case-row-top"><strong>{item.subject}</strong><time>{item.updated}</time></span><span className="case-account">{item.account} · {item.address}</span><span className="case-preview">{item.preview}</span><span className="case-row-bottom"><span className={`channel-tag channel-${item.channel}`}>{item.channel === 'sip' ? <Phone size={12} /> : item.channel === 'whatsapp' ? <span className="wa-glyph" aria-hidden="true">w</span> : <FileClock size={12} />}{channelLabel[item.channel]}</span><span className={item.state === 'revision' ? 'status-text status-warning' : 'status-text'}>{item.status}</span></span></span>
              {item.unread ? <span className="unread-count" aria-label={`${item.unread} mensaje sin leer`}>{item.unread}</span> : null}
            </button>)}
            {visibleCases.length === 0 ? <div className="empty-state"><CircleHelp size={20} /><strong>No hay casos con ese filtro</strong><span>Prueba con otro nombre, cuenta o estado.</span></div> : null}
          </div>
          <div className="queue-footer"><span className="sync-mark"><span />Datos sintéticos</span><span>Actualizado ahora</span></div>
        </section>

        <section className={`conversation-panel ${mobilePanel === 'conversation' ? 'mobile-visible' : ''}`} aria-labelledby="conversation-title">
          <div className="conversation-header"><button className="back-mobile" type="button" onClick={() => setMobilePanel('cases')} aria-label="Volver a la lista"><ChevronDown size={18} /></button><div className="contact-avatar">{selected.account.slice(-2)}</div><div className="conversation-person"><div className="person-title-row"><h2 id="conversation-title">{selected.account}</h2><span className={`state-pill ${selected.state === 'revision' ? 'pill-warning' : 'pill-good'}`}>{selected.status}</span></div><p>{selected.address} <span aria-hidden="true">·</span> Caso {selected.id}</p></div><div className="conversation-actions"><button className="icon-button" type="button" onClick={() => setNotice('Llamada SIP de demostración. No se inició una llamada real.')} aria-label="Iniciar llamada SIP demo"><Phone size={17} /></button><button className="icon-button" type="button" onClick={() => setMobilePanel('details')} aria-label="Ver ficha del caso"><FileClock size={17} /></button><button className="icon-button" type="button" aria-label="Más acciones del caso"><MoreHorizontal size={18} /></button></div></div>
          <div className="conversation-context"><span className="context-icon"><AlertTriangle size={15} /></span><span><strong>{selected.state === 'revision' ? 'Lectura en revisión · cargo detenido' : 'Lectura validada · seguimiento abierto'}</strong><small>{selected.state === 'revision' ? 'No se calcula un cargo hasta validar la evidencia.' : 'La atención y la lectura están vinculadas a este caso.'}</small></span><button type="button" className="context-link" onClick={() => setMobilePanel('details')}>Ver lectura</button></div>
          <div className="message-stream" role="log" aria-label="Historial de la conversación" aria-live="polite">
            <div className="day-divider"><span>Hoy · 6 de diciembre</span></div>
            {timeline.map((event) => <article key={event.id} className={`message message-${event.actor === 'Cliente' || event.actor === 'customer' ? 'incoming' : event.kind === 'system' ? 'system' : 'outgoing'}`}>
              {event.kind === 'system' ? <div className="system-event"><span className="system-icon"><ShieldCheck size={15} /></span><div><strong>Registro del sistema</strong><p>{event.text}</p><time>{event.time} · {channelLabel[event.channel]}</time></div></div> : <><div className="message-meta"><strong>{event.actor}</strong><span>{channelLabel[event.channel]}</span><time>{event.time}</time></div><p>{event.text}</p>{event.kind === 'evidence' ? <div className="evidence-preview"><Image size={16} /><span>Foto del medidor <small>Adjunto de demostración</small></span><span className="evidence-review">No legible</span></div> : null}</>}
            </article>)}
            <div className="demo-disclaimer"><span className="demo-dot" />Conversación de demostración · WhatsApp y SIP simulados</div>
          </div>
          <form className="reply-composer" onSubmit={sendReply}><label className="sr-only" htmlFor="reply-input">Escribir una respuesta de demostración</label><textarea id="reply-input" value={reply} onChange={(event) => setReply(event.target.value)} placeholder="Escribe una respuesta de demostración…" rows={2} /><div className="composer-footer"><div className="composer-channel"><span className="channel-tag channel-whatsapp"><span className="wa-glyph" aria-hidden="true">w</span>WhatsApp demo</span><span>Identidad verificada en el caso</span></div><button className="send-button" type="submit" disabled={!reply.trim()}><Send size={15} /><span>Registrar respuesta</span></button></div></form>
          {notice ? <div className="inline-notice" role="status"><span>{notice}</span><button type="button" onClick={() => setNotice('')} aria-label="Cerrar aviso"><X size={15} /></button></div> : null}
        </section>

        <aside className={`detail-panel ${mobilePanel === 'details' ? 'mobile-visible' : ''}`} aria-labelledby="detail-title">
          <div className="detail-header"><button className="back-mobile" type="button" onClick={() => setMobilePanel('conversation')} aria-label="Volver a la conversación"><ChevronDown size={18} /></button><div><p className="eyebrow">Cuenta de servicio</p><h2 id="detail-title">Ficha del caso</h2></div><button className="icon-button" type="button" aria-label="Más opciones de ficha"><MoreHorizontal size={18} /></button></div>
          <div className="detail-scroll"><section className="detail-section account-summary"><div className="account-heading"><span className="account-mark"><Droplets size={17} /></span><div><strong>{selected.account}</strong><span>Servicio residencial · sintético</span></div></div><dl className="detail-kv"><div><dt>Dirección</dt><dd>{selected.address}</dd></div><div><dt>Medidor</dt><dd className="mono">MED-00{selected.account.slice(-2)}</dd></div><div><dt>Reclamo</dt><dd>{selected.subject}</dd></div><div><dt>Canal inicial</dt><dd>{channelLabel[selected.channel]}</dd></div></dl></section>
            <section className="detail-section reading-card"><div className="section-title"><div><p className="eyebrow">Último ciclo observado</p><h3>Lecturas del medidor</h3></div><span className={`reading-state ${selected.state === 'revision' ? 'reading-review' : 'reading-valid'}`}><span className="state-symbol">{selected.state === 'revision' ? <AlertTriangle size={13} /> : <Check size={13} />}</span>{selected.state === 'revision' ? 'Por revisar' : 'Validada'}</span></div><div className="reading-comparison"><div><span>Anterior</span><strong className="mono">120 <small>m³</small></strong><time>1 nov 2026</time></div><span className="reading-arrow" aria-hidden="true">→</span><div><span>Actual</span><strong className="mono">{selected.state === 'revision' ? '—' : '128'} <small>m³</small></strong><time>{selected.state === 'revision' ? 'Foto ilegible' : '1 dic 2026'}</time></div></div><div className={selected.state === 'revision' ? 'calculation blocked' : 'calculation'}><span>{selected.state === 'revision' ? <X size={14} /> : <Waves size={14} />}Consumo calculado</span><strong>{selected.state === 'revision' ? 'Pendiente de validación' : '8 m³'}</strong></div><div className="evidence-line"><span className="evidence-icon"><Image size={16} /></span><span><strong>{selected.state === 'revision' ? 'Evidencia no legible' : 'Foto asociada a la lectura'}</strong><small>Captura sintética · integridad SHA-256</small></span><button type="button" className="text-action" onClick={() => setNotice('La foto original aparecerá cuando se conecte la cámara ESP32-CAM.')}>Ver evidencia</button></div>{selected.state === 'revision' ? <div className="human-review-note"><ShieldCheck size={15} /><span>La lectura necesita revisión humana. AlCubico no estima el dígito ni calcula un cargo.</span></div> : null}</section>
            <section className="detail-section case-summary"><div className="section-title"><div><p className="eyebrow">Trazabilidad</p><h3>Resumen del caso</h3></div><button className="text-action" type="button" onClick={() => setNotice('Exportación disponible cuando el backend esté conectado.')}>Exportar</button></div><div className="trace-row"><span className="trace-icon trace-whatsapp"><span className="wa-glyph" aria-hidden="true">w</span></span><span><strong>WhatsApp</strong><small>Mensaje recibido · hilo del caso</small></span><time>10:39</time></div><div className="trace-row"><span className="trace-icon trace-sip"><Phone size={14} /></span><span><strong>Telefonía SIP</strong><small>Nota de llamada · mismo caso</small></span><time>10:42</time></div><div className="trace-footer"><span>Canales simulados</span><span className="trace-dash" /><span>1 caso</span></div></section>
            <section className="detail-section service-note"><div className="section-title"><div><p className="eyebrow">Operación</p><h3>Próximo paso</h3></div></div><p>{selected.state === 'revision' ? 'Solicitar una captura legible o asignar una revisión de terreno.' : 'Revisar la variación antes de emitir cualquier comunicación sobre la cuenta.'}</p><button className="secondary-action" type="button" onClick={() => setNotice('Tarea registrada en la demostración local.')}>Asignar revisión</button></section></div>
        </aside>
      </main>
      <div className="mobile-nav" role="group" aria-label="Paneles de la bandeja"><button type="button" className={mobilePanel === 'cases' ? 'mobile-nav-active' : ''} onClick={() => setMobilePanel('cases')}><Menu size={17} />Casos</button><button type="button" className={mobilePanel === 'conversation' ? 'mobile-nav-active' : ''} onClick={() => setMobilePanel('conversation')}><Headset size={17} />Conversación</button><button type="button" className={mobilePanel === 'details' ? 'mobile-nav-active' : ''} onClick={() => setMobilePanel('details')}><FileClock size={17} />Ficha</button></div>
      <div className="toast-region" aria-live="polite" aria-atomic="true">{notice ? <span>{notice}</span> : null}</div>
    </div>
  );
}

const savedMode = localStorage.getItem('alcubico-mode');
if (savedMode === 'dia' || savedMode === 'noche') document.documentElement.dataset.mode = savedMode;

createRoot(document.getElementById('root')!).render(<App />);
