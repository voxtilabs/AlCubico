import { useEffect, useId, useState, type CSSProperties } from 'react';
import {
  Check, CircleHelp, Clock3, Download, Droplets,
  ImageOff, Moon, Sun, TriangleAlert, type LucideIcon,
} from 'lucide-react';
import './oficina-cliente.css';

type Bill = {
  id: string;
  kind: 'boleta' | 'factura';
  folio: string;
  period: string;
  dueDate: string;
  serviceAmountClp: number | null;
  totalClp: number;
  paymentStatus: 'paid' | 'unpaid' | 'unknown';
  hasPdf: boolean;
};

type OfficeData = {
  account: { accountId: string; address: string; meter: string; tariff: string; name: string };
  bills: Bill[];
  cases: { caseId: string; subject: string; status: 'open' | 'in_progress' | 'resolved'; openedAt: string }[];
  photos: { id: string; at: string; readingId: string | null }[];
  readings: { readingId: string; takenAt: string; value: number; unit: string; legible: boolean }[];
};

type LoadState = { status: 'loading' | 'error' | 'expired' } | { status: 'ready'; data: OfficeData };
type Badge = { label: string; tone: 'good' | 'warning' | 'neutral' | 'info'; icon: LucideIcon };

const endpoint = `${import.meta.env.BASE_URL}api/client-office`;
const peso = new Intl.NumberFormat('es-CL', { style: 'currency', currency: 'CLP' });
const number = new Intl.NumberFormat('es-CL', { maximumFractionDigits: 6 });
const compact = new Intl.NumberFormat('es-CL', { notation: 'compact', maximumFractionDigits: 2 });
const monthText = new Intl.DateTimeFormat('es-CL', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const monthShort = new Intl.DateTimeFormat('es-CL', { month: 'short', timeZone: 'UTC' });
const santiago = 'America/Santiago';
const calendarDate = new Intl.DateTimeFormat('es-CL', { dateStyle: 'medium', timeZone: 'UTC' });
const localDate = new Intl.DateTimeFormat('es-CL', { dateStyle: 'medium', timeZone: santiago });
const dateOnly = /^\d{4}-\d{2}-\d{2}$/;
const validPeriod = /^\d{4}-(0[1-9]|1[0-2])$/;
const kinds = { boleta: 'Boleta', factura: 'Factura' };
const paymentKeys = ['paid', 'unpaid', 'unknown'] as const;

const payments: Record<Bill['paymentStatus'], Badge & { plural: string }> = {
  paid: { label: 'Pagado', plural: 'Pagadas', tone: 'good', icon: Check },
  unpaid: { label: 'Impago', plural: 'Impagas', tone: 'warning', icon: Clock3 },
  unknown: { label: 'Por confirmar', plural: 'Por confirmar', tone: 'neutral', icon: CircleHelp },
};

const caseStatuses: Record<OfficeData['cases'][number]['status'], Badge> = {
  open: { label: 'Abierto', tone: 'neutral', icon: Clock3 },
  in_progress: { label: 'En trámite', tone: 'info', icon: Clock3 },
  resolved: { label: 'Resuelto', tone: 'good', icon: Check },
};

function Status({ badge, label = badge.label }: { badge: Badge; label?: string }) {
  const Icon = badge.icon;
  return <span className="oc-status" data-tone={badge.tone}><Icon size={14} aria-hidden="true" />{label}</span>;
}

function DateLabel({ date }: { date: string }) {
  const parsed = new Date(date);
  if (!Number.isFinite(parsed.getTime())) return <>Fecha no disponible</>;
  return <time dateTime={date}>{(dateOnly.test(date) ? calendarDate : localDate).format(parsed)}</time>;
}

function periodDate(period: string) {
  return new Date(`${period}-01T00:00:00Z`);
}

function formatPeriod(period: string) {
  return validPeriod.test(period) ? monthText.format(periodDate(period)) : 'Período no disponible';
}

function newestFirst<T>(items: T[], date: (item: T) => string) {
  return [...items].sort((a, b) => Date.parse(date(b)) - Date.parse(date(a)));
}

export function OficinaCliente({ mode, onMode }: { mode: 'dia' | 'noche'; onMode: () => void }) {
  const mainId = useId();
  const [request, setRequest] = useState(0);
  const [state, setState] = useState<LoadState>({ status: 'loading' });

  useEffect(() => {
    const controller = new AbortController();

    async function load() {
      try {
        const response = await fetch(endpoint, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
        if (controller.signal.aborted) return;
        if (response.status === 401) {
          setState({ status: 'expired' });
          window.dispatchEvent(new Event('alcubico-session-expired'));
          return;
        }
        if (!response.ok) throw new Error('No se pudo cargar la oficina');
        const data: OfficeData = await response.json();
        if (!data?.account || !Array.isArray(data.bills) || !Array.isArray(data.cases) ||
          !Array.isArray(data.photos) || !Array.isArray(data.readings)) throw new Error('Respuesta incompleta');
        if (!controller.signal.aborted) setState({ status: 'ready', data });
      } catch {
        if (!controller.signal.aborted) setState({ status: 'error' });
      }
    }

    void load();
    return () => controller.abort();
  }, [request]);

  return (
    <div className="oc" data-office-mode={mode}>
      <a className="oc-skip" href={`#${mainId}`} onClick={(event) => {
        event.preventDefault();
        document.getElementById(mainId)?.focus();
      }}>Saltar al contenido</a>
      <header className="oc-header">
        <div className="oc-container oc-header-inner">
          <div className="oc-brand"><span className="oc-brand-mark"><Droplets size={18} aria-hidden="true" /></span>AlCubico</div>
          <button className="oc-button oc-mode" type="button" onClick={onMode}>
            {mode === 'dia' ? <Moon size={17} aria-hidden="true" /> : <Sun size={17} aria-hidden="true" />}
            {mode === 'dia' ? 'Modo noche' : 'Modo día'}
          </button>
        </div>
      </header>
      <main className="oc-container oc-main" id={mainId} tabIndex={-1}>
        <div className="oc-intro">
          <h1>Oficina del cliente</h1>
          <p>Consulta tus documentos de cobro, el estado de tus casos y el registro de tu medidor.</p>
        </div>
        {state.status === 'ready' ? <OfficeContent data={state.data} /> : (
          <div className="oc-panel oc-notice">
            {state.status === 'loading' && <p role="status">Cargando los datos de tu cuenta…</p>}
            {state.status === 'expired' && <p role="alert">Tu sesión venció. Vuelve a ingresar.</p>}
            {state.status === 'error' && <>
              <p role="alert">No pudimos cargar los datos de tu cuenta. Intenta de nuevo.</p>
              <button className="oc-button" type="button" onClick={() => {
                setState({ status: 'loading' });
                setRequest((value) => value + 1);
              }}>Reintentar</button>
            </>}
          </div>
        )}
      </main>
    </div>
  );
}

function OfficeContent({ data }: { data: OfficeData }) {
  const { account, bills, cases, photos, readings } = data;
  const counts = { paid: 0, unpaid: 0, unknown: 0 };
  for (const bill of bills) counts[bill.paymentStatus]++;

  return (
    <div className="oc-sections">
      <section className="oc-account oc-panel" aria-label="Datos de la cuenta">
        <dl>
          <div><dt>Titular del servicio</dt><dd>{account.name}</dd></div>
          <div><dt>Dirección del servicio</dt><dd>{account.address}</dd></div>
          <div><dt>N.º de cuenta</dt><dd className="oc-code">{account.accountId}</dd></div>
          <div><dt>Medidor</dt><dd className="oc-code">{account.meter}</dd></div>
          <div><dt>Tarifa</dt><dd>{account.tariff}</dd></div>
        </dl>
      </section>

      <div className="oc-overview">
        <BillingChart bills={bills} />
        <section className="oc-panel oc-payment-summary" aria-label="Estados de pago">
          <h2>Estados de pago</h2>
          <p>Documentos de cobro de todos los períodos disponibles.</p>
          <dl>{paymentKeys.map((status) => <div key={status}>
            <dt><Status badge={payments[status]} label={payments[status].plural} /></dt><dd>{counts[status]}</dd>
          </div>)}</dl>
        </section>
      </div>

      <Bills bills={bills} />

      <div className="oc-records">
        <section className="oc-panel oc-record" aria-label="Casos de atención">
          <h2>Casos de atención</h2>
          {!cases.length ? <p className="oc-empty">No hay casos registrados para esta cuenta.</p> : (
            <ul className="oc-list" role="list">
              {newestFirst(cases, (item) => item.openedAt).map((item) => <li key={item.caseId}>
                <div><strong>{item.subject}</strong><span className="oc-detail">Folio <span className="oc-code">{item.caseId}</span> · <DateLabel date={item.openedAt} /></span></div>
                <Status badge={caseStatuses[item.status]} />
              </li>)}
            </ul>
          )}
        </section>
        <section className="oc-panel oc-record" aria-label="Historial de lecturas">
          <h2>Historial de lecturas</h2>
          {!readings.length ? <p className="oc-empty">No hay lecturas registradas para este medidor.</p> : (
            <ul className="oc-list" role="list">
              {newestFirst(readings, (item) => item.takenAt).map((item) => <li key={item.readingId}>
                <div><strong><DateLabel date={item.takenAt} /></strong><span className="oc-detail">Lectura <span className="oc-code">{item.readingId}</span></span></div>
                {item.legible ? (
                  <strong className="oc-reading-value">{number.format(item.value)} {item.unit === 'm3' ? 'm³' : item.unit}</strong>
                ) : <Status badge={{ label: 'No legible', tone: 'warning', icon: TriangleAlert }} />}
              </li>)}
            </ul>
          )}
        </section>
      </div>

      <section className="oc-panel oc-record" aria-label="Fotos del medidor">
        <h2>Fotos del medidor</h2>
        {!photos.length ? <p className="oc-empty">No hay fotos registradas para este medidor.</p> : (
          <ul className="oc-photos" role="list">
            {newestFirst(photos, (item) => item.at).map((item) => <li key={item.id}><MeterPhoto photo={item} /></li>)}
          </ul>
        )}
      </section>
    </div>
  );
}

function MeterPhoto({ photo }: { photo: OfficeData['photos'][number] }) {
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const src = `${endpoint}/photos/${encodeURIComponent(photo.id)}`;
  return <figure>
    <div className="oc-photo-frame" data-state={status}>
      {status !== 'error' && <img src={src} alt="Foto del medidor de agua" loading="lazy" decoding="async"
        onLoad={() => setStatus('ready')} onError={() => setStatus('error')} />}
      {status === 'loading' && <p>Cargando foto…</p>}
      {status === 'error' && <p role="status"><ImageOff size={18} aria-hidden="true" />No se pudo cargar la foto.</p>}
    </div>
    <figcaption>
      <strong><DateLabel date={photo.at} /></strong>
      <span className="oc-detail">{photo.readingId ? <>Lectura <span className="oc-code">{photo.readingId}</span></> : 'Sin lectura asociada'}</span>
    </figcaption>
  </figure>;
}

function Bills({ bills }: { bills: Bill[] }) {
  const id = useId();
  const [period, setPeriod] = useState('');
  const [kind, setKind] = useState('');
  const [payment, setPayment] = useState('');
  const periods = [...new Set(bills.map((bill) => bill.period).filter((period) => validPeriod.test(period)))].sort().reverse();
  const filtered = bills.filter((bill) => (!period || bill.period === period) && (!kind || bill.kind === kind) &&
    (!payment || bill.paymentStatus === payment))
    .sort((a, b) => b.period.localeCompare(a.period) || b.dueDate.localeCompare(a.dueDate));

  return <section className="oc-panel oc-bills" aria-labelledby={id}>
    <div className="oc-bills-heading">
      <h2 id={id}>Boletas y facturas</h2>
      <p>El total de cada documento puede incluir saldos anteriores.</p>
    </div>
    {!bills.length ? <p className="oc-empty">No hay boletas ni facturas registradas para esta cuenta.</p> : <>
      <div className="oc-filters" role="group" aria-label="Filtros de documentos">
        <div><label htmlFor={`${id}-period`}>Período</label>
          <select id={`${id}-period`} value={period} onChange={(event) => setPeriod(event.target.value)}>
            <option value="">Todos los períodos</option>
            {periods.map((value) => <option key={value} value={value}>{formatPeriod(value)}</option>)}
          </select></div>
        <div><label htmlFor={`${id}-kind`}>Tipo</label>
          <select id={`${id}-kind`} value={kind} onChange={(event) => setKind(event.target.value)}>
            <option value="">Todos los tipos</option><option value="boleta">Boleta</option><option value="factura">Factura</option>
          </select></div>
        <div><label htmlFor={`${id}-payment`}>Estado de pago</label>
          <select id={`${id}-payment`} value={payment} onChange={(event) => setPayment(event.target.value)}>
            <option value="">Todos los estados</option>
            {paymentKeys.map((value) => <option key={value} value={value}>{payments[value].plural}</option>)}
          </select></div>
      </div>
      <p className="oc-result-count" role="status">
        {filtered.length} {filtered.length === 1 ? 'documento' : 'documentos'}
      </p>
      {!filtered.length ? <p className="oc-empty">No hay documentos que coincidan con los filtros.</p> : (
        <table className="oc-table oc-bill-table" aria-labelledby={id}>
          <thead><tr><th scope="col">Documento</th><th scope="col">Estado</th><th scope="col">Total (CLP)</th></tr></thead>
          <tbody>{filtered.map((bill) => <tr key={bill.id}>
            <th scope="row">
              <span>{kinds[bill.kind]} <span className="oc-code">{bill.folio}</span></span>
              <span className="oc-detail">{formatPeriod(bill.period)}</span>
              <span className="oc-detail">Vence: <DateLabel date={bill.dueDate} /></span>
            </th>
            <td><Status badge={payments[bill.paymentStatus]} /></td>
            <td>
              <strong className="oc-bill-total">{peso.format(bill.totalClp)}</strong>
              {bill.hasPdf ? <a className="oc-pdf" href={`${endpoint}/bills/${encodeURIComponent(bill.id)}/pdf`}
                download aria-label={`Descargar PDF: ${kinds[bill.kind]} ${bill.folio}`}>
                <Download size={14} aria-hidden="true" />Descargar PDF
              </a> : <span className="oc-detail">Sin PDF</span>}
            </td>
          </tr>)}</tbody>
        </table>
      )}
    </>}
  </section>;
}

type Month = { key: string; date: Date } & (
  { amount: number; state: 'known' } | { amount: null; state: 'no_bills' | 'missing_amount' }
);

function billingMonths(bills: Bill[]): Month[] {
  const grouped = new Map<string, { sum: number; complete: boolean }>();
  for (const bill of bills) {
    if (!validPeriod.test(bill.period)) continue;
    const entry = grouped.get(bill.period) ?? { sum: 0, complete: true };
    if (bill.serviceAmountClp === null) entry.complete = false;
    else entry.sum += bill.serviceAmountClp;
    grouped.set(bill.period, entry);
  }

  const latest = [...grouped.keys()].sort().at(-1);
  const start = latest ? periodDate(latest) : new Date();
  const [year, month] = latest ? latest.split('-').map(Number) : santiagoMonth(start);
  start.setUTCFullYear(year, month - 6, 1);

  return Array.from({ length: 6 }, (_, index) => {
    const date = new Date(start);
    date.setUTCMonth(start.getUTCMonth() + index);
    const key = date.toISOString().slice(0, 7);
    const entry = grouped.get(key);
    if (!entry) return { key, date, amount: null, state: 'no_bills' };
    if (!entry.complete) return { key, date, amount: null, state: 'missing_amount' };
    return { key, date, amount: entry.sum, state: 'known' };
  });
}

function santiagoMonth(date: Date) {
  const parts = new Intl.DateTimeFormat('es-CL', { year: 'numeric', month: 'numeric', timeZone: santiago }).formatToParts(date);
  return [Number(parts.find((part) => part.type === 'year')?.value), Number(parts.find((part) => part.type === 'month')?.value)];
}

function monthlyValue(month: Month) {
  if (month.amount !== null) return peso.format(month.amount);
  return month.state === 'no_bills' ? 'Sin documentos' : 'Monto no disponible';
}

function plotScale(months: Month[]) {
  const values = months.flatMap((month) => month.amount === null ? [] : [month.amount]);
  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values);
  if (min === max) return { ticks: [0], position: () => 0 };
  const roughStep = (max - min) / 4;
  const order = 10 ** Math.floor(Math.log10(roughStep));
  const step = Math.max(1, ([1, 2, 2.5, 5, 10].find((factor) => factor * order >= roughStep) ?? 10) * order);
  const first = Math.floor(min / step);
  const last = Math.ceil(max / step);
  const ticks = Array.from({ length: last - first + 1 }, (_, index) => (first + index) * step);
  return { ticks, position: (amount: number) => 100 * (amount / step - first) / (last - first) };
}

function BillingChart({ bills }: { bills: Bill[] }) {
  const id = useId();
  const [showTable, setShowTable] = useState(false);
  const [active, setActive] = useState<string | null>(null);
  const months = billingMonths(bills);
  const { ticks, position } = plotScale(months);
  const baseline = position(0);
  const useCompact = Math.max(...ticks.map(Math.abs)) >= 10_000;

  return <section className="oc-panel oc-chart-panel" aria-labelledby={`${id}-title`}>
    <div className="oc-chart-heading">
      <div>
        <h2 id={`${id}-title`}>Gastos facturados del servicio</h2>
        <p id={`${id}-range`} className="oc-chart-range">{formatPeriod(months[0].key)} a {formatPeriod(months[5].key)} · CLP</p>
      </div>
      <button type="button" className="oc-button" aria-controls={`${id}-view`} onClick={() => {
        setActive(null);
        setShowTable((value) => !value);
      }}>{showTable ? 'Ver gráfico' : 'Ver tabla'}</button>
    </div>
    <p className="oc-chart-note" id={`${id}-note`}>
      {bills.length ? 'Seis meses hasta el último período facturado.' : 'Últimos seis meses, incluido el actual.'}{' '}
      No incluye saldos anteriores. Si falta un monto del servicio, no se muestra una suma parcial.
    </p>
    <div id={`${id}-view`}>
      {showTable ? (
        <table className="oc-table oc-month-table" aria-labelledby={`${id}-title`} aria-describedby={`${id}-range ${id}-note`}>
          <thead><tr><th scope="col">Mes</th><th scope="col">Monto del servicio (CLP)</th></tr></thead>
          <tbody>{months.map((month) => <tr key={month.key}>
            <th scope="row">{formatPeriod(month.key)}</th><td>{monthlyValue(month)}</td>
          </tr>)}</tbody>
        </table>
      ) : <>
        <div className="oc-chart" role="group" aria-labelledby={`${id}-title`} aria-describedby={`${id}-range ${id}-note`}
          onPointerLeave={(event) => {
            const focused = event.currentTarget.querySelector<HTMLElement>('button:focus-visible');
            setActive((value) => value && (focused?.dataset.period ?? null));
          }} onKeyDown={(event) => { if (event.key === 'Escape') setActive(null); }}>
          <div className="oc-plot">
            <div className="oc-grid" aria-hidden="true">{ticks.map((tick) => (
              <div className="oc-tick" key={tick} data-zero={tick === 0} style={{ bottom: `${position(tick)}%` }}>
                <span>{useCompact ? compact.format(tick) : number.format(tick)}</span>
              </div>
            ))}</div>
            <div className="oc-months">{months.map((month) => {
              const tooltipId = `${id}-${month.key}`;
              const amountPosition = position(month.amount ?? 0);
              const mark = month.amount === null ? 'missing' : month.amount === 0 ? 'zero' : 'bar';
              return <div className="oc-month" key={month.key}>
                <button type="button" className="oc-point" data-period={month.key}
                  aria-label={formatPeriod(month.key)} aria-describedby={tooltipId}
                  onPointerEnter={() => setActive(month.key)} onFocus={() => setActive(month.key)}
                  onBlur={() => setActive((value) => value === month.key ? null : value)} onClick={() => setActive(month.key)}>
                  <span className="oc-point-area" aria-hidden="true">
                    <span className="oc-mark" data-mark={mark} data-negative={month.amount !== null && month.amount < 0}
                      style={{ '--bottom': `${Math.min(baseline, amountPosition)}%`, '--height': `${Math.abs(baseline - amountPosition)}%` } as CSSProperties} />
                  </span>
                  <span className="oc-month-label" aria-hidden="true">{monthShort.format(month.date).replace(/\.$/, '')}</span>
                </button>
                <span id={tooltipId} role="tooltip" className="oc-tooltip" hidden={active !== month.key}>
                  <span aria-hidden="true">{formatPeriod(month.key)}</span><strong>{monthlyValue(month)}</strong>
                </span>
              </div>;
            })}</div>
          </div>
        </div>
        <div className="oc-chart-key" aria-hidden="true">
          <span><i data-mark="zero" />Monto de $0</span><span><i data-mark="missing" />Sin datos</span>
        </div>
      </>}
    </div>
  </section>;
}
