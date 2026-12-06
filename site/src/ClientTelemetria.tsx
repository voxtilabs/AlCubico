import { useEffect, useState } from 'react';

export const cuentaConTelemetria = 'WX-000001';

type Telemetria = {
  accountId: string; numeroCliente: string; medidor: string;
  lecturaAcumuladaLitros: number | null; consumoObservadoLitros: number | null;
  diasPeriodo: number; diasConCobertura: number; capturasValidas: number; capturasEnRevision: number;
  ultimaLectura: { fecha: string; confianza: number | null } | null;
  ultimaCaptura: { fecha: string; estado: 'validada' | 'revision' } | null;
  fotos: Array<{ id: string; fecha: string; estado: 'validada' | 'revision' }>;
  historial: Array<{ fecha: string; litros: number | null; validas: number; revision: number }>;
  patronConsumo: 'sin_historial' | 'normal' | 'aumento_puntual' | 'anormal_sostenido';
  tarifa: { comuna: string; prestador: string; fuente: string; periodo: 'punta' | 'no_punta';
    cargoFijoClp: number; aguaClpM3: number; alcantarilladoClpM3: number;
    sobreconsumoClpM3: number | null; umbralSobreconsumoReferenciaM3: number | null } | null;
  cierreMes: { mes: string; consumoObservadoLitros: number | null; consumoProyectadoLitros: number | null;
    montoReferencialClp: number | null; diasBase: number };
};

const patron = {
  sin_historial: 'Historial insuficiente',
  normal: 'Dentro del patrón habitual',
  aumento_puntual: 'Aumento puntual',
  anormal_sostenido: 'Aumento sostenido',
};
const numero = new Intl.NumberFormat('es-CL', { maximumFractionDigits: 2 });
const peso = new Intl.NumberFormat('es-CL', { style: 'currency', currency: 'CLP', maximumFractionDigits: 0 });
const calendario = new Intl.DateTimeFormat('es-CL', { timeZone: 'UTC', day: 'numeric', month: 'short' });
const mes = new Intl.DateTimeFormat('es-CL', { timeZone: 'UTC', month: 'long', year: 'numeric' });
const momento = new Intl.DateTimeFormat('es-CL', {
  timeZone: 'America/Santiago', dateStyle: 'short', timeStyle: 'short',
});
const base = (import.meta.env?.BASE_URL ?? '/').replace(/\/$/, '');

function litros(value: number | null) {
  return value === null ? 'Sin datos' : numero.format(value) + ' L';
}

export function ClientTelemetria({ historial }: { historial: boolean }) {
  const [data, setData] = useState<Telemetria | null>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let stopped = false;
    const controller = new AbortController();
    async function refresh() {
      try {
        const response = await fetch(base + '/api/telemetria', { cache: 'no-store', signal: controller.signal });
        if (response.status === 401 && !stopped) window.dispatchEvent(new Event('alcubico-session-expired'));
        if (!response.ok) throw new Error('telemetria_no_disponible');
        const payload = await response.json() as Telemetria;
        if (payload.accountId !== cuentaConTelemetria) throw new Error('cuenta_invalida');
        if (!stopped) { setData(payload); setFailed(false); }
      } catch {
        if (!stopped) setFailed(true);
      }
    }
    void refresh();
    const interval = window.setInterval(() => { void refresh(); }, 45_000);
    return () => { stopped = true; controller.abort(); window.clearInterval(interval); };
  }, [retry]);

  if (!data) return <section className="client-stack">
    <p role="status">{failed ? 'El servicio de lecturas está temporalmente fuera de línea.' : 'Consultando lecturas…'}</p>
    {failed && <button className="text-action" type="button" onClick={() => { setFailed(false); setRetry(value => value + 1); }}>Volver a intentar</button>}
  </section>;
  if (historial) return <div className="client-stack">
    <section className="detail-section" aria-labelledby="historial-medidor">
      <div className="section-title"><h1 id="historial-medidor">Historial de {data.diasPeriodo} días</h1></div>
      {failed && <p role="status">Mostrando la última consulta disponible.</p>}
      {data.historial.length === 0 ? <p className="section-p">El historial diario no está disponible en esta consulta.</p> :
        <table className="client-table">
          <thead><tr><th scope="col">Fecha</th><th scope="col">Consumo</th><th scope="col">Válidas</th><th scope="col">En revisión</th></tr></thead>
          <tbody>{data.historial.map(dia => <tr key={dia.fecha}>
            <td><time dateTime={dia.fecha}>{calendario.format(new Date(dia.fecha))}</time></td>
            <td>{litros(dia.litros)}</td><td>{dia.validas}</td><td>{dia.revision}</td>
          </tr>)}</tbody>
        </table>}
    </section>
  </div>;

  const tarifa = data.tarifa;
  return (
    <div className="client-stack">
      <section className="detail-section meter-hero" aria-labelledby="medidor-al3">
        <div className="section-title"><h1 id="medidor-al3">Lecturas del medidor</h1></div>
        <p className="section-p">Cliente {data.numeroCliente} · Medidor <strong>{data.medidor}</strong>{tarifa && <> · {tarifa.comuna}</>}</p>
        {failed && <p role="status">Mostrando la última consulta disponible.</p>}
        <dl className="meter-instruments">
          <div className="meter-dial"><dt>Lectura acumulada</dt><dd>{data.lecturaAcumuladaLitros===null?'Sin datos':<>{numero.format(data.lecturaAcumuladaLitros)}<small> L</small></>}</dd></div>
          <div className="meter-period"><dt>Consumo en {data.diasPeriodo} días</dt><dd>{litros(data.consumoObservadoLitros)}</dd></div>
        </dl>
        {data.ultimaLectura && <p className="section-p">
          Última lectura válida <time dateTime={data.ultimaLectura.fecha}>{momento.format(new Date(data.ultimaLectura.fecha))}</time>
          {data.ultimaLectura.confianza !== null && <> · {numero.format(data.ultimaLectura.confianza)} % de confianza OCR</>}
        </p>}
        {data.ultimaCaptura && <p className="section-p">
          Última captura <time dateTime={data.ultimaCaptura.fecha}>{momento.format(new Date(data.ultimaCaptura.fecha))}</time>
          {' · '}{data.ultimaCaptura.estado === 'validada' ? 'Validada' : 'En revisión'}
        </p>}
        <p className="section-p">
          <strong>{patron[data.patronConsumo]}</strong> · {data.diasConCobertura} días con consumo medido · {data.capturasValidas} válidas · {data.capturasEnRevision} en revisión
        </p>
      </section>
      <section className="detail-section billing-summary" aria-labelledby="cierre-al3">
        <div className="section-title"><h2 id="cierre-al3">Cierre de {mes.format(new Date(data.cierreMes.mes + '-01'))}</h2></div>
        <dl className="telemetria-metricas telemetria-cierre">
          <div><dt>Consumo observado</dt><dd>{litros(data.cierreMes.consumoObservadoLitros)}</dd></div>
          <div><dt>Consumo proyectado</dt><dd>{litros(data.cierreMes.consumoProyectadoLitros)}</dd></div>
          <div><dt>Cobro estimado</dt>
            <dd>{data.cierreMes.montoReferencialClp === null ? 'Pendiente' : peso.format(data.cierreMes.montoReferencialClp)}</dd></div>
        </dl>
        <p className="section-p">{data.cierreMes.consumoProyectadoLitros === null
          ? 'La proyección aparece al reunir suficientes días con lecturas válidas.'
          : `Estimación referencial con ${data.cierreMes.diasBase} días de cobertura.`}</p>
        {tarifa && <p className="section-p">
          {peso.format(tarifa.cargoFijoClp)} de cargo fijo · {numero.format(tarifa.aguaClpM3)} CLP/m³ de agua · {numero.format(tarifa.alcantarilladoClpM3)} CLP/m³ de alcantarillado
          {' · '}<a href={tarifa.fuente}>Tarifa {tarifa.periodo === 'punta' ? 'punta' : 'no punta'} de {tarifa.prestador}</a>
        </p>}
      </section>
      {data.fotos?.length > 0 && <section className="detail-section" aria-labelledby="fotos-medidor">
        <div className="section-title"><h2 id="fotos-medidor">Fotos recientes del medidor</h2></div>
        <div className="telemetria-fotos">
          {data.fotos.map(foto => {
            const url = base + '/api/telemetria/foto/' + foto.id + '.jpg';
            const fecha = momento.format(new Date(foto.fecha));
            return <figure key={foto.id}>
              <a href={url} download={`medidor-${foto.fecha.replace(/[:.]/g, '-')}.jpg`}>
                <img src={url} loading="lazy" width="320" height="240" alt={`Descargar foto del medidor del ${fecha}`} />
              </a>
              <figcaption><time dateTime={foto.fecha}>{fecha}</time> · {foto.estado === 'validada' ? 'Validada' : 'En revisión'}</figcaption>
            </figure>;
          })}
        </div>
      </section>}
    </div>
  );
}
