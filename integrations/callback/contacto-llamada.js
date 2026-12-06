'use strict';

(() => {
  const form = document.getElementById('callback-form');
  const submit = document.getElementById('callback-submit');
  const result = document.getElementById('callback-status');
  if (!form || !submit || !result) return;

  let lastValues = '';
  let requestId;
  const messages = {
    invalid_request: 'Revisa el teléfono chileno, el tema y la autorización.',
    rate_limited: 'Alcanzaste el límite de solicitudes. Inténtalo más tarde.',
    not_scheduled: 'ALcubico no pudo programar esta llamada. Vuelve a solicitarla en unos minutos.',
  };

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submit.disabled || !form.reportValidity()) return;
    const values = new FormData(form);
    const params = { phone: values.get('phone'), topic: values.get('topic'), authorized: values.has('authorized') };
    const currentValues = JSON.stringify(params);
    if (currentValues !== lastValues) {
      requestId = crypto.randomUUID();
      lastValues = currentValues;
    }
    submit.disabled = true;
    result.textContent = 'Solicitando tu llamada…';
    try {
      const response = await fetch(form.action, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...params, requestId }),
        signal: AbortSignal.timeout(30000),
      });
      if (response.status === 429) {
        result.textContent = messages.rate_limited;
        return;
      }
      const payload = await response.json();
      if (response.status === 202 && payload.status === 'accepted') {
        result.textContent = 'Te llamamos al número que indicaste.';
        form.reset();
        lastValues = '';
      } else if (response.status === 202 && payload.status === 'pending') {
        result.textContent = 'Recibimos tu solicitud. Si en un minuto no te llama ALcubico, vuelve a enviarla.';
      } else {
        result.textContent = messages[payload.error] || 'No pudimos confirmar tu solicitud. Inténtalo de nuevo.';
        if (payload.error === 'not_scheduled') lastValues = '';
      }
    } catch {
      result.textContent = 'No pudimos confirmar tu solicitud. Inténtalo de nuevo.';
    } finally {
      submit.disabled = false;
    }
  });
  submit.disabled = false;
})();
