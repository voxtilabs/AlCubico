'use strict';

/**
 * AlCubico demo (site/app.js).
 * - Valida lecturas en el navegador con las mismas reglas V1-V5 (lib/validate.js).
 * - WhatsApp y SIP registran eventos sobre el MISMO caso (demo, sin red).
 * Sin dependencias; sin llamadas ni mensajes reales.
 */

(function () {
  // Copia mínima e inline de lib/validate.js (el mockup es estático y no usa bundler).
  const DEFAULT_MAX_JUMP = 1000;

  function validateReading(reading, previous, opts) {
    const maxJump = opts && Number.isFinite(opts.maxJump) ? opts.maxJump : DEFAULT_MAX_JUMP;
    if (!Number.isInteger(reading && reading.value) || reading.value < 0) {
      return { valid: false, reason: 'valor_invalido', billingBlocked: false, suspicious: false };
    }
    if (reading.value === 0 && previous && Number.isInteger(previous.value) && previous.value > 0) {
      return { valid: false, reason: 'cero_posterior', billingBlocked: false, suspicious: false };
    }
    if (previous && Number.isInteger(previous.value) && reading.value < previous.value) {
      return { valid: false, reason: 'retroceso', billingBlocked: false, suspicious: false };
    }
    const legible = reading && reading.evidence && reading.evidence.legible === true;
    const jump = previous && Number.isInteger(previous.value) ? reading.value - previous.value : null;
    const suspicious = jump !== null && jump > maxJump;
    return { valid: true, reason: null, billingBlocked: !legible, suspicious };
  }

  const REASONS = {
    valor_invalido: 'El valor debe ser un entero mayor o igual a 0.',
    retroceso: 'Lectura menor que la anterior (retroceso). No es válida.',
    cero_posterior: 'Cero solo se acepta como primera lectura. No es válida.',
  };

  function el(id) { return document.getElementById(id); }

  function badge(text, cls) {
    const b = document.createElement('span');
    b.className = 'badge ' + cls;
    b.textContent = text;
    return b;
  }

  // ---- demo de reglas de lectura ----
  function runDemo(ev) {
    ev.preventDefault();
    const prev = parseInt(el('demo-prev').value, 10);
    const value = parseInt(el('demo-value').value, 10);
    const legible = document.querySelector('input[name="legible"]:checked')?.value === 'legible';
    const out = el('demo-result');
    out.textContent = '';

    const current = {
      value: Number.isNaN(value) ? 'x' : value,
      evidence: { legible },
    };
    const previous = Number.isNaN(prev) ? null : { value: prev };
    const r = validateReading(current, previous);

    if (!r.valid) {
      out.appendChild(badge('Lectura inválida', 'badge-invalid'));
      const p = document.createElement('p');
      p.textContent = REASONS[r.reason] || 'Lectura inválida.';
      out.appendChild(p);
      return;
    }

    out.appendChild(badge('Lectura válida', 'badge-ok'));
    if (r.suspicious) {
      out.appendChild(badge('Sospechosa (salto alto)', 'badge-suspicious'));
    }
    if (r.billingBlocked) {
      out.appendChild(badge('Cargo bloqueado (evidencia ilegible)', 'badge-block'));
      const p = document.createElement('p');
      p.textContent = 'Regla demo: una lectura ilegible no se cobra hasta que haya evidencia legible.';
      out.appendChild(p);
    } else {
      const p = document.createElement('p');
      p.textContent = 'Lectura válida y cobrable.';
      out.appendChild(p);
    }
  }

  // ---- canales: mismo caso ----
  const CHANNEL_LABEL = { whatsapp: 'WhatsApp', sip: 'Llamada SIP' };
  let eventSeq = 0;

  function addCaseEvent(channel) {
    const list = el('case-events');
    const tpl = el('event-tpl');
    if (!list || !tpl) { return; }

    const node = tpl.content.firstElementChild.cloneNode(true);
    const now = new Date();
    const hhmm = now.toTimeString().slice(0, 5);

    node.querySelector('time').textContent = hhmm;
    node.querySelector('time').dateTime = now.toISOString();
    node.querySelector('[data-dot-channel]').className = 't-dot ' + (channel === 'sip' ? 't-sip' : 't-wa');
    node.querySelector('[data-channel-name]').textContent = CHANNEL_LABEL[channel] || channel;
    node.querySelector('[data-actor]').textContent = channel === 'sip' ? 'agente' : 'cliente';
    node.querySelector('[data-note]').textContent = 'Evento demo: apertura del canal registrado en el mismo caso '
      + el('case-id').value + ' (sin llamada ni mensaje real).';

    list.appendChild(node);
    eventSeq += 1;
  }

  function bind() {
    const form = el('demo-form');
    if (form) { form.addEventListener('submit', runDemo); }
    for (const id of ['wa-btn', 'sip-btn']) {
      const btn = el(id);
      if (btn) {
        btn.addEventListener('click', function () {
          addCaseEvent(this.dataset.channel);
          this.setAttribute('aria-pressed', 'true');
          window.setTimeout(() => this.removeAttribute('aria-pressed'), 400);
        });
      }
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bind);
  } else {
    bind();
  }
})();
