import { useEffect, useState } from 'react';

export const cuentaConTelemetria = 'WX-000001';
export const endpointTelemetria = import.meta.env.BASE_URL + 'api/telemetria';

export type TelemetriaOficina = {
  accountId: string;
  medidor: string;
  fuente: 'aws-ocr';
  lecturaAcumuladaLitros: number | null;
  consumoObservadoLitros: number | null;
  diasPeriodo: number;
  diasConCobertura: number;
  capturasValidas: number;
  capturasEnRevision: number;
  ultimaLectura: { fecha: string; confianza: number | null } | null;
  ultimaCaptura: { fecha: string; estado: 'validada' | 'revision' } | null;
  historial: { fecha: string; litros: number | null; validas: number; revision: number }[];
  fotos: { id: string; fecha: string; estado: 'validada' | 'revision' }[];
  fotosValidadas?: TelemetriaOficina['fotos'];
  tarifa: {
    prestador: string; comuna: string; fuente: string; periodo: 'punta' | 'no_punta';
    cargoFijoClp: number; aguaClpM3: number; alcantarilladoClpM3: number;
  } | null;
  cierreMes: {
    mes: string; consumoProyectadoLitros: number | null; montoReferencialClp: number | null;
    montoObservadoClp?: number | null;
  };
};

export function useTelemetriaOficina(accountId: string) {
  const [data, setData] = useState<TelemetriaOficina | null>(null);
  const [failed, setFailed] = useState(false);
  const [request, setRequest] = useState(0);

  useEffect(() => {
    if (accountId !== cuentaConTelemetria) return;
    const controller = new AbortController();
    async function refresh() {
      try {
        const response = await fetch(endpointTelemetria, {
          credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (!response.ok) throw new Error('Telemetría no disponible');
        const result: TelemetriaOficina = await response.json();
        if (result?.accountId !== accountId || result.fuente !== 'aws-ocr' || !result.cierreMes
            || !Array.isArray(result.historial) || !Array.isArray(result.fotos)) {
          throw new Error('Respuesta de telemetría incompleta');
        }
        if (!controller.signal.aborted) {
          setData(result);
          setFailed(false);
        }
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    }
    void refresh();
    const timer = window.setInterval(() => { void refresh(); }, 45_000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [accountId, request]);

  return {
    data: data?.accountId === accountId ? data : null,
    failed,
    retry: () => { setFailed(false); setRequest(value => value + 1); },
  };
}
