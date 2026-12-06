import { useEffect, useState } from 'react';
import type { AdminMetrics, BillingMonth } from '../../admin-metricas.mts';
import './metricas-admin.css';

const locale = 'es-CL';
const fullMonth = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' });
const shortMonth = new Intl.DateTimeFormat(locale, { month: 'short', timeZone: 'UTC' });
const count = new Intl.NumberFormat(locale);
const compact = new Intl.NumberFormat(locale, { notation: 'compact', maximumSignificantDigits: 3 });
const clp = new Intl.NumberFormat(locale, { style: 'currency', currency: 'CLP' });
const localPeriod = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', timeZone: 'America/Santiago' });
const periodDate = (period: string) => new Date(`${period}-01T00:00:00Z`);
// es-CL capitaliza todas las palabras ("Diciembre De 2026"); se deja solo la inicial en mayúscula.
const monthName = (period: string) => { const s = fullMonth.format(periodDate(period)); return s.charAt(0).toLocaleUpperCase('es-CL') + s.slice(1).toLocaleLowerCase('es-CL'); };
const amount = (serviceClp: string) => clp.format(BigInt(serviceClp));

function currentPeriod() {
  const parts = localPeriod.formatToParts(new Date());
  return `${parts.find(part => part.type === 'year')?.value}-${parts.find(part => part.type === 'month')?.value}`;
}

function amountLabel(month: BillingMonth) {
  if (month.serviceClp !== null) return amount(month.serviceClp);
  return month.documents === 0 ? 'Sin documentos' : 'Importe incompleto';
}

function axisCeiling(max: number) {
  if (max < 2) return 2;
  const base = 10 ** Math.floor(Math.log10(max));
  return ([1, 2, 2.5, 5, 10].find(step => step * base >= max) ?? 10) * base;
}

function BillingChart({ period, months }: { period: string; months: BillingMonth[] }) {
  const [selected, setSelected] = useState(period);
  const [focused, setFocused] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const active = months.find(month => month.period === (focused ?? hovered ?? selected)) ?? months[months.length - 1];
  const ceiling = axisCeiling(Math.max(...months.map(month => Number(month.serviceClp ?? 0))));
  const hasAmounts = months.some(month => month.serviceClp !== null);

  return <section className="mx-panel mx-billing" aria-labelledby="mx-billing-title">
    <h2 id="mx-billing-title">Facturado por el servicio</h2>
    <p className="mx-note">{monthName(months[0].period)} a {monthName(period)} · Pesos chilenos (CLP), sin deuda previa.</p>
    <figure className="mx-figure" aria-labelledby="mx-billing-title" aria-describedby="mx-chart-note">
      <div className="mx-plot">
        <div className="mx-gridlines" aria-hidden="true">
          {(hasAmounts ? [ceiling, ceiling / 2, 0] : [0]).map(value =>
            <div className="mx-gridline" key={value} style={{ bottom: `${100 * value / ceiling}%` }}>
              <span>{value >= 10_000 ? compact.format(value) : count.format(value)}</span>
            </div>)}
        </div>
        <div className="mx-bars" role="group" aria-label="Meses de facturación">
          {months.map(month => {
            const val = month.serviceClp === null ? null : Number(month.serviceClp);
            return <button key={month.period} type="button" className="mx-bar-button"
              aria-label={`${monthName(month.period)}: ${amountLabel(month)}`}
              aria-pressed={selected === month.period}
              onFocus={() => setFocused(month.period)} onBlur={() => setFocused(null)}
              onPointerEnter={event => { if (event.pointerType !== 'touch') setHovered(month.period); }}
              onPointerLeave={() => setHovered(null)}
              onClick={() => setSelected(month.period)}>
              <span aria-hidden="true" className="mx-bar-track">
                {val === null ? <span className="mx-bar-missing">–</span>
                  : <span className={`mx-bar${val === 0 ? ' mx-bar-zero' : ''}`} style={{ height: `${100 * val / ceiling}%` }} />}
              </span>
              <span aria-hidden="true" className="mx-bar-month">
                {shortMonth.format(periodDate(month.period)).replace('.', '')}{' '}
                <span>{month.period.slice(2, 4)}</span>
              </span>
            </button>;
          })}
        </div>
      </div>
      <figcaption className="mx-note mx-plot-caption" id="mx-chart-note">
        El guion indica que no hay importe utilizable. Selecciona un mes para fijar su detalle.
      </figcaption>
    </figure>
    <div className="mx-month-detail" aria-label="Detalle del mes" role="group">
      <span className="mx-month-name">{monthName(active.period)}</span>
      <strong>{amountLabel(active)}</strong>
      <p className="mx-note">{count.format(active.documents)} {active.documents === 1 ? 'documento' : 'documentos'}
        {active.missingServiceAmounts > 0 && ` · ${count.format(active.missingServiceAmounts)} sin importe del servicio`}</p>
    </div>
    <details className="mx-table-details">
      <summary>Ver tabla mensual</summary>
      <table>
        <caption>Facturación mensual del servicio, en CLP</caption>
        <thead><tr><th scope="col">Mes</th><th scope="col">Documentos</th><th scope="col">Importe</th></tr></thead>
        <tbody>{months.map(month => <tr key={month.period}>
          <th scope="row">{monthName(month.period)}</th>
          <td>{count.format(month.documents)}</td>
          <td>{amountLabel(month)}{month.missingServiceAmounts > 0 &&
            <small>{count.format(month.missingServiceAmounts)} sin importe</small>}</td>
        </tr>)}</tbody>
      </table>
    </details>
  </section>;
}

function Breakdown({ rows }: { rows: [string, number][] }) {
  return <dl className="mx-breakdown">{rows.map(([label, value]) => <div key={label}>
    <dt>{label}</dt><dd>{count.format(value)}</dd>
  </div>)}</dl>;
}

function PeriodMetrics({ data }: { data: AdminMetrics }) {
  const { documents, cases, readings } = data;
  const pendingReadings = readings.illegible + readings.noBaseline + readings.rollback + readings.unitChange;
  return <aside className="mx-period-metrics" aria-labelledby="mx-period-title">
    <h2 id="mx-period-title">{monthName(data.period)}</h2>
    <section className="mx-panel mx-metric">
      <h3>Estado de los documentos</h3>
      <p className="mx-figure-value">{count.format(documents.total)} <span>emitidos del período</span></p>
      <Breakdown rows={[
        ['Pagados', documents.paid], ['Impagos', documents.unpaid], ['Por confirmar', documents.unknown],
      ]} />
      <p className="mx-note">Estado actual de boletas y facturas del mes. No hay fechas de pago para calcular recaudo.</p>
    </section>
    <section className="mx-panel mx-metric">
      <h3>Casos pendientes</h3>
      <p className="mx-figure-value">{count.format(cases.open + cases.inProgress)} <span>de {count.format(cases.total)} abiertos en el mes</span></p>
      <Breakdown rows={[
        ['Abiertos', cases.open], ['En atención', cases.inProgress], ['Resueltos', cases.resolved],
      ]} />
      <p className="mx-note">Estado actual de los casos abiertos en el mes, no el saldo histórico de la bandeja.</p>
    </section>
    <section className="mx-panel mx-metric">
      <h3>Lecturas pendientes de revisión</h3>
      <p className="mx-figure-value">{count.format(pendingReadings)} <span>de {count.format(readings.total)} tomadas en el mes</span></p>
      <Breakdown rows={[
        ['Ilegibles', readings.illegible], ['Sin base de comparación', readings.noBaseline],
        ['Retroceso', readings.rollback], ['Cambio de unidad', readings.unitChange],
      ]} />
      <p className="mx-note">Se compara con la lectura anterior, incluso de otro mes. No incluye cuentas sin lectura.</p>
    </section>
    <p className="mx-note mx-timezone">Mes calendario según la hora de Chile continental (America/Santiago).</p>
  </aside>;
}

type RequestState = 'loading' | 'ready' | 'invalid' | 'error';

export function MetricasAdmin() {
  const [period, setPeriod] = useState(currentPeriod);
  const [data, setData] = useState<AdminMetrics | null>(null);
  const [state, setState] = useState<RequestState>('loading');
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
      setState('invalid');
      return;
    }
    const controller = new AbortController();
    setState('loading');
    const params = new URLSearchParams({ period });
    fetch(`${import.meta.env.BASE_URL}api/admin/metricas?${params}`, { signal: controller.signal, cache: 'no-store' })
      .then(async response => {
        if (response.status === 401) window.dispatchEvent(new Event('alcubico-session-expired'));
        if (!response.ok) throw new Error('Respuesta no disponible');
        const result: AdminMetrics = await response.json();
        if (result.period !== period || result.billing?.length !== 6 || !result.documents || !result.cases || !result.readings) {
          throw new Error('Métricas incompletas');
        }
        if (!controller.signal.aborted) {
          setData(result);
          setState('ready');
        }
      })
      .catch(() => { if (!controller.signal.aborted) setState('error'); });
    return () => controller.abort();
  }, [period, retry]);

  return <main className="mx-admin" id="gestion-main" tabIndex={-1}>
    <header className="mx-header">
      <p>Administración de suministros</p>
      <h1>Métricas</h1>
      <p>Facturación del servicio y pendientes de atención y lecturas.</p>
    </header>
    <div className="mx-toolbar">
      <label>Mes de consulta
        <input type="month" value={period} onChange={event => setPeriod(event.target.value)}
          min="0001-01" max="9999-12" aria-invalid={state === 'invalid' || undefined}
          aria-describedby={state === 'invalid' ? 'mx-period-status' : undefined} />
      </label>
      {state === 'error' && <button className="mx-retry" type="button" onClick={() => setRetry(value => value + 1)}>Reintentar</button>}
    </div>
    <div className="mx-feedback" role="status" id="mx-period-status">
      {state === 'invalid' && 'Elige un mes válido en formato AAAA-MM.'}
      {state === 'loading' && 'Consultando métricas…'}
      {state === 'error' && 'No se pudieron consultar las métricas.'}
      {state !== 'ready' && data && ` Se muestran los datos de ${monthName(data.period)}.`}
    </div>
    {data && <div className="mx-layout" aria-busy={state === 'loading'}>
      <BillingChart key={data.period} period={data.period} months={data.billing} />
      <PeriodMetrics data={data} />
    </div>}
  </main>;
}
