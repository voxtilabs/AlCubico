import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

type Json = Record<string, unknown>;
type Tarifa = {
  comuna: string; prestador: string; vigente_desde: string; fuente: string; fijo_clp: string;
  agua_no_punta_clp_m3: string; agua_punta_clp_m3: string; alcantarillado_clp_m3: string;
  sobreconsumo_clp_m3: string;
};
type TarifaAplicada = {
  cargoFijoClp: number;
  aguaClpM3: number;
  alcantarilladoClpM3: number;
  sobreconsumoClpM3: number | null;
  umbralSobreconsumoReferenciaM3: number | null;
};
const tarifas: Tarifa[] = JSON.parse(readFileSync(
  process.env.AL3_TARIFAS_ARCHIVO ?? resolve('docs/grafana/tarifas.json'), 'utf8'));
const fechaChile = new Intl.DateTimeFormat('sv-SE', {
  year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'America/Santiago',
});
const DIA_MS = 86_400_000;
export const calidadesLecturaValida = ['ok', 'missing_baseline', 'gap', 'recovery'];

function filas(value: unknown): Json[] {
  return Array.isArray(value)
    ? value.filter((row): row is Json => row !== null && typeof row === 'object' && !Array.isArray(row)) : [];
}

function enteroDia(value: string): number {
  return Date.parse(value + 'T00:00:00Z') / DIA_MS;
}

function sumar(consumos: number[]): number {
  return consumos.reduce((total, litros) => total + litros, 0);
}

function montoConTarifa(litros: number | null, tarifa: TarifaAplicada | null): number | null {
  if (litros === null || tarifa === null) return null;
  const volumen = litros / 1000;
  const excedente = tarifa.umbralSobreconsumoReferenciaM3 === null
    ? 0 : Math.max(0, volumen - tarifa.umbralSobreconsumoReferenciaM3);
  const agua = (volumen - excedente) * tarifa.aguaClpM3 + excedente * (tarifa.sobreconsumoClpM3 ?? tarifa.aguaClpM3);
  return Math.round(tarifa.cargoFijoClp + agua + volumen * tarifa.alcantarilladoClpM3);
}

export function evaluarConsumo(comuna: string, diarias: unknown, capturas: unknown, ahora = new Date()) {
  const hoy = fechaChile.format(ahora);
  const mes = hoy.slice(0, 7);
  const mesEnNumero = Number(hoy.slice(5, 7));
  const diasDelMes = new Date(Date.UTC(Number(hoy.slice(0, 4)), mesEnNumero, 0)).getUTCDate();
  const diasTranscurridos = Number(hoy.slice(-2)) - 1;
  const punta = mesEnNumero === 12 || mesEnNumero <= 3;
  const vigente = tarifas.find(item => item.comuna === comuna && item.vigente_desde <= hoy);
  const tarifa = vigente ? {
    comuna: vigente.comuna, prestador: vigente.prestador, vigenteDesde: vigente.vigente_desde, fuente: vigente.fuente,
    periodo: punta ? 'punta' as const : 'no_punta' as const,
    cargoFijoClp: Number(vigente.fijo_clp),
    aguaClpM3: Number(punta ? vigente.agua_punta_clp_m3 : vigente.agua_no_punta_clp_m3),
    alcantarilladoClpM3: Number(vigente.alcantarillado_clp_m3),
    sobreconsumoClpM3: punta ? Number(vigente.sobreconsumo_clp_m3) : null,
    umbralSobreconsumoReferenciaM3: punta ? 30 : null,
  } : null;

  const alcances = new Map<string, { min: number; max: number }>();
  for (const row of filas(capturas)) {
    if (row.status !== 'READING' || typeof row.time !== 'string' || typeof row.reading_liters !== 'number'
        || !calidadesLecturaValida.includes(String(row.quality))) continue;
    const tiempo = Date.parse(row.time);
    if (!Number.isFinite(tiempo)) continue;
    const dia = fechaChile.format(tiempo);
    const rango = alcances.get(dia);
    alcances.set(dia, rango ? { min: Math.min(tiempo, rango.min), max: Math.max(tiempo, rango.max) }
      : { min: tiempo, max: tiempo });
  }

  const observados = new Map<string, number>();
  for (const row of filas(diarias)) {
    if (typeof row.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.day) && row.day <= hoy
        && row.coverage === true && typeof row.consumption_liters === 'number'
        && Number.isFinite(row.consumption_liters) && row.consumption_liters >= 0) {
      observados.set(row.day, row.consumption_liters);
    }
  }
  const completos = [...observados].filter(([dia]) => {
    const rango = alcances.get(dia);
    return dia < hoy && rango !== undefined && rango.max - rango.min >= 16 * 60 * 60 * 1000;
  }).sort(([a], [b]) => a.localeCompare(b));
  const recientes = completos.slice(-3);
  const referencia = completos.slice(0, -3).slice(-14).map(([, litros]) => litros).sort((a, b) => a - b);
  let patron: 'sin_historial' | 'normal' | 'aumento_puntual' | 'anormal_sostenido' = 'sin_historial';
  const consecutivos = recientes.length === 3 && recientes.every(([dia], index) => enteroDia(dia) === enteroDia(hoy) - 3 + index);
  if (consecutivos && referencia.length >= 7) {
    const medio = Math.floor(referencia.length / 2);
    const normal = (referencia[medio] + referencia[Math.floor((referencia.length - 1) / 2)]) / 2;
    if (normal > 0) {
      const elevados = recientes.filter(([, litros]) => litros > normal * 1.5).length;
      patron = elevados === 3 ? 'anormal_sostenido' : elevados > 0 ? 'aumento_puntual' : 'normal';
    }
  }

  const litrosMes = [...observados].filter(([dia]) => dia.startsWith(mes)).map(([, litros]) => litros);
  const observadoMes = litrosMes.length ? sumar(litrosMes) : null;
  const basePronostico = completos.filter(([dia]) => dia.startsWith(mes)).map(([, litros]) => litros);
  const suficientes = basePronostico.length >= 7 && basePronostico.length >= Math.ceil(diasTranscurridos * .7);
  const proyectado = suficientes ? Math.max(observadoMes ?? 0, sumar(basePronostico) / basePronostico.length * diasDelMes) : null;
  return {
    tarifa,
    patronConsumo: patron,
    cierreMes: {
      mes, consumoObservadoLitros: observadoMes,
      montoObservadoClp: montoConTarifa(observadoMes, tarifa),
      consumoProyectadoLitros: proyectado === null ? null : Math.round(proyectado),
      montoReferencialClp: montoConTarifa(proyectado, tarifa), diasBase: basePronostico.length,
    },
  };
}
