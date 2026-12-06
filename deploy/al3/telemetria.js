'use strict';

const status = document.getElementById('telemetria-estado');
const number = new Intl.NumberFormat('es-CL', { maximumFractionDigits: 3 });

function volumen(value) {
  return typeof value === 'number' ? number.format(value) + ' m³' : 'Sin datos';
}

fetch('/api/ingesta?accountId=WX-000001', { cache: 'no-store' })
  .then(async response => {
    if (!response.ok) throw new Error('unavailable');
    const data = await response.json();
    const lectura = data.telemetria;
    if (lectura?.accountId !== 'WX-000001') throw new Error('unexpected_account');
    status.textContent = lectura.estado === 'con_lectura' ? 'Lectura disponible en AWS'
      : lectura.estado === 'en_revision' ? 'Capturas en revisión' : 'Sin lecturas disponibles';
    document.getElementById('telemetria-lectura').textContent = volumen(lectura.lecturaAcumuladaM3);
    document.getElementById('telemetria-consumo').textContent = volumen(lectura.consumoObservadoM3);
    document.getElementById('telemetria-cobertura').textContent = lectura.diasConCobertura + ' de ' + lectura.diasPeriodo;
    document.getElementById('telemetria-revision').textContent = String(lectura.capturasEnRevision);
    document.getElementById('telemetria-datos').hidden = false;
  })
  .catch(() => { status.textContent = 'Telemetría temporalmente no disponible'; });
