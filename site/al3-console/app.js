'use strict';

async function cargarBandeja() {
  const estado = document.getElementById('api-state');
  const sync = document.getElementById('last-sync');
  const cont = document.getElementById('cases-container');
  try {
    const res = await fetch('/api/bandeja', { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    const m = data.metricas || {};
    document.getElementById('m-casos').textContent = String(m.casos ?? 0);
    document.getElementById('m-abiertos').textContent = String(m.abiertos ?? 0);
    document.getElementById('m-wa').textContent = String((m.porCanal && m.porCanal.whatsapp) ?? 0);
    document.getElementById('m-sip').textContent = String((m.porCanal && m.porCanal.sip) ?? 0);

    const items = Array.isArray(data.items) ? data.items : [];
    if (items.length === 0) {
      cont.className = 'cases-empty';
      cont.textContent = 'Sin eventos registrados aún. Los webhooks de WhatsApp, SIP y ESP32-CAM aparecerán aquí en tiempo real.';
    } else {
      cont.className = '';
      cont.innerHTML = '';
      for (const item of items) {
        const row = document.createElement('div');
        row.className = 'case-row';
        const left = document.createElement('div');
        const idEl = document.createElement('div');
        idEl.className = 'case-id';
        idEl.textContent = item.casoId + ' · ' + item.subject;
        const subEl = document.createElement('div');
        subEl.className = 'case-sub';
        subEl.textContent = 'Cuenta: ' + item.accountId + ' · Canales: ' + (item.canales || []).join(', ');
        left.appendChild(idEl);
        left.appendChild(subEl);
        const badge = document.createElement('span');
        badge.className = 'badge';
        badge.textContent = item.status || 'abierto';
        row.appendChild(left);
        row.appendChild(badge);
        cont.appendChild(row);
      }
    }
    estado.textContent = 'En línea';
    sync.textContent = 'Actualizado ' + new Date().toLocaleTimeString('es-CL');
  } catch (err) {
    estado.textContent = 'Sin conexión';
    document.getElementById('dot-api').className = 'dot dot-err';
  }
}

document.getElementById('btn-refresh').addEventListener('click', cargarBandeja);
cargarBandeja();
setInterval(cargarBandeja, 15000);
