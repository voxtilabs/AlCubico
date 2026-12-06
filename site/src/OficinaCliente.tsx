import { useEffect, useId, useState, type CSSProperties, type ReactNode } from 'react';
import {
  Check, CircleHelp, Clock3, Download, Droplets,
  ImageOff, Moon, Sun, TriangleAlert, type LucideIcon,
} from 'lucide-react';
import { cuentaConTelemetria, endpointTelemetria, useTelemetriaOficina, type TelemetriaOficina } from './telemetria-oficina';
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
const captureDate = new Intl.DateTimeFormat('es-CL', { dateStyle: 'medium', timeStyle: 'short', timeZone: santiago });
const rateNumber = new Intl.NumberFormat('es-CL', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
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

function DateLabel({ date, withTime = false }: { date: string; withTime?: boolean }) {
  const parsed = new Date(date);
  if (!Number.isFinite(parsed.getTime())) return <>Fecha no disponible</>;
  return <time dateTime={date}>{(dateOnly.test(date) ? calendarDate : withTime ? captureDate : localDate).format(parsed)}</time>;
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
        {state.status === 'ready' ? <OfficeContent key={state.data.account.accountId} data={state.data} /> : (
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
  const linked = account.accountId === cuentaConTelemetria;
  const meter = useTelemetriaOficina(account.accountId);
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

      {linked && <MeterSummary {...meter} account={account} />}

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
        {linked ? <MeterHistory data={meter.data} failed={meter.failed} /> : <section className="oc-panel oc-record" aria-label="Historial de lecturas">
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
        </section>}
      </div>

      <section className="oc-panel oc-record" aria-label={linked ? 'Fotos con lectura validada' : 'Fotos del medidor'}>
        <h2>{linked ? 'Fotos con lectura validada' : 'Fotos del medidor'}</h2>
        {linked ? <AwsMeterPhotos data={meter.data} failed={meter.failed} /> : !photos.length ? <p className="oc-empty">No hay fotos registradas para este medidor.</p> : (
          <ul className="oc-photos" role="list">
            {newestFirst(photos, (item) => item.at).map((item) => <li key={item.id}>
              <MeterPhoto at={item.at} src={endpoint + '/photos/' + encodeURIComponent(item.id)}
                detail={item.readingId ? <>Lectura <span className="oc-code">{item.readingId}</span></> : 'Sin lectura asociada'} />
            </li>)}
          </ul>
        )}
      </section>
    </div>
  );
}

function liters(value: number | null) {
  return value === null ? 'Sin datos' : number.format(value) + ' L';
}

function TariffPdf({ account, data }: { account: OfficeData['account']; data: TelemetriaOficina }) {
  const [status, setStatus] = useState<'idle' | 'loading' | 'error'>('idle');

  async function openPdf() {
    const tab = window.open('', '_blank');
    if (tab) tab.opener = null;
    let url: string | undefined;
    setStatus('loading');
    try {
      const { crearFichaTarifaria } = await import('./ficha-tarifaria-pdf');
      const pdf = await crearFichaTarifaria(account, data, `${import.meta.env.BASE_URL}marca-orilla.png`);
      if (tab?.closed) {
        setStatus('idle');
        return;
      }
      const pdfUrl = URL.createObjectURL(pdf);
      url = pdfUrl;
      if (tab) {
        tab.location.replace(pdfUrl);
        const watchClosed = window.setInterval(() => {
          if (!tab.closed) return;
          window.clearInterval(watchClosed);
          URL.revokeObjectURL(pdfUrl);
        }, 2_000);
      } else {
        const link = document.createElement('a');
        link.href = pdfUrl;
        link.download = 'AL3-ficha-tarifaria.pdf';
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(pdfUrl), 60_000);
      }
      setStatus('idle');
    } catch {
      if (url) URL.revokeObjectURL(url);
      tab?.close();
      setStatus('error');
    }
  }

  return <>
    <p>
      <button className="oc-tariff-pdf" type="button" disabled={status === 'loading'} onClick={openPdf}>
        {status === 'loading' ? 'Generando ficha…' : 'Ficha de tarifa AL3 (PDF)'}
      </button>
      {data.tarifa?.comuna && ` · ${data.tarifa.comuna}`}
      {' · '}{data.tarifa?.periodo === 'punta' ? 'Período punta' : 'Período no punta'}
    </p>
    {status === 'error' && <p className="oc-meter-details" role="status">No se pudo abrir la ficha PDF. Intenta nuevamente.</p>}
  </>;
}

function MeterSummary({ account, data, failed, retry }: ReturnType<typeof useTelemetriaOficina> & { account: OfficeData['account'] }) {
  return <section className="oc-panel oc-meter" aria-labelledby="oc-meter-title">
    <h2 id="oc-meter-title">Lectura del medidor y tarifa</h2>
    {!data ? <div className="oc-notice oc-meter-details">
      <p role="status">{failed ? 'No pudimos consultar las lecturas y tarifas de AWS.' : 'Consultando el medidor en AWS…'}</p>
      {failed && <button className="oc-button" type="button" onClick={retry}>Reintentar</button>}
    </div> : <>
      {failed && <p className="oc-meter-details" role="status">Mostrando la última consulta de AWS disponible.</p>}
      <dl className="oc-meter-values">
        <div><dt>Lectura acumulada</dt><dd>{liters(data.lecturaAcumuladaLitros)}</dd></div>
        <div><dt>Consumo observado en {data.diasPeriodo} días</dt><dd>{liters(data.consumoObservadoLitros)}</dd></div>
        <div><dt>Total aproximado con lo medido · {formatPeriod(data.cierreMes.mes)}</dt>
          <dd>{data.cierreMes.montoObservadoClp == null ? 'Sin datos' : peso.format(data.cierreMes.montoObservadoClp)}</dd></div>
      </dl>
      <p className="oc-meter-details">
        AWS OCR · {data.capturasValidas} capturas válidas · {data.capturasEnRevision} en revisión
        {' · '}Cobertura de {data.diasConCobertura} {data.diasConCobertura === 1 ? 'día' : 'días'}
      </p>
      {(data.ultimaCaptura || data.ultimaLectura) && <dl className="oc-meter-times">
        {data.ultimaCaptura && <div><dt>Última foto recibida por AWS</dt>
          <dd><DateLabel date={data.ultimaCaptura.fecha} withTime /> · {data.ultimaCaptura.estado === 'validada' ? 'Validada' : 'En revisión'}</dd></div>}
        {data.ultimaLectura && <div><dt>Última lectura validada</dt>
          <dd><DateLabel date={data.ultimaLectura.fecha} withTime /></dd></div>}
      </dl>}
      <p className="oc-meter-details">
        {data.cierreMes.montoObservadoClp != null && 'Incluye el cargo fijo mensual y los cargos del consumo medido hasta ahora. '}
        {data.cierreMes.montoReferencialClp === null
          ? 'El total al cierre del mes está pendiente por falta de cobertura.'
          : 'Total proyectado al cierre ' + peso.format(data.cierreMes.montoReferencialClp) + '.'}
      </p>
      {data.tarifa && <div className="oc-meter-tariff">
        <TariffPdf account={account} data={data} />
        <dl className="oc-meter-rates">
          <div><dt>Cargo fijo</dt><dd>{peso.format(data.tarifa.cargoFijoClp)}</dd></div>
          <div><dt>Agua potable</dt><dd>{rateNumber.format(data.tarifa.aguaClpM3)} CLP/m³</dd></div>
          <div><dt>Alcantarillado</dt><dd>{rateNumber.format(data.tarifa.alcantarilladoClpM3)} CLP/m³</dd></div>
        </dl>
      </div>}
    </>}
  </section>;
}

function MeterHistory({ data, failed }: { data: TelemetriaOficina | null; failed: boolean }) {
  const days = data?.historial.filter(day => day.validas > 0 || day.revision > 0 || day.litros !== null) ?? [];
  return <section className="oc-panel oc-record" aria-label="Historial de lecturas">
    <h2>Historial de lecturas</h2>
    {days.length ? <ul className="oc-list" role="list">{days.map(day => <li key={day.fecha}>
      <div><strong><DateLabel date={day.fecha} /></strong>
        <span className="oc-detail">{day.validas} válidas · {day.revision} en revisión</span></div>
      <strong className="oc-reading-value">{liters(day.litros)}</strong>
    </li>)}</ul> : <p className="oc-empty">{data ? 'No hay capturas en el período.'
      : failed ? 'El historial de AWS no está disponible.' : 'Consultando el historial en AWS…'}</p>}
  </section>;
}

function AwsMeterPhotos({ data, failed }: { data: TelemetriaOficina | null; failed: boolean }) {
  const photos = (data?.fotosValidadas ?? data?.fotos ?? []).filter(photo => photo.estado === 'validada');
  if (!photos.length) return <p className="oc-empty">{data ? 'Todavía no hay fotos con lectura validada para mostrar.'
    : failed ? 'No pudimos consultar las fotos de AWS.' : 'Consultando fotos del medidor…'}</p>;
  return <ul className="oc-photos" role="list">{photos.map(photo => <li key={photo.id}>
    <MeterPhoto at={photo.fecha} src={endpointTelemetria + '/foto/' + encodeURIComponent(photo.id) + '.jpg'}
      detail="Lectura validada" withTime />
  </li>)}</ul>;
}

function MeterPhoto({ at, src, detail, withTime }: { at: string; src: string; detail: ReactNode; withTime?: boolean }) {
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  return <figure>
    <div className="oc-photo-frame" data-state={status}>
      {status !== 'error' && <img src={src} alt="Foto del medidor de agua" loading="lazy" decoding="async"
        onLoad={() => setStatus('ready')} onError={() => setStatus('error')} />}
      {status === 'loading' && <p>Cargando foto…</p>}
      {status === 'error' && <p role="status"><ImageOff size={18} aria-hidden="true" />No se pudo cargar la foto.</p>}
    </div>
    <figcaption>
      <strong><DateLabel date={at} withTime={withTime} /></strong>
      <span className="oc-detail">{detail}</span>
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
  if (!bills.length) return <section className="oc-panel oc-chart-panel" aria-labelledby={id}>
    <h2 id={id}>Gastos facturados del servicio</h2>
    <p className="oc-empty">Aún no hay documentos de cobro para calcular los gastos facturados.</p>
  </section>;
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
