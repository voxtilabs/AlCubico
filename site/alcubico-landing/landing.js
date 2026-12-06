const openVideo = document.querySelector('#reproducir');
const videoDialog = document.querySelector('#video-dialog');
const video = document.querySelector('#caso-video');

openVideo.addEventListener('click', (event) => {
  if (typeof videoDialog.showModal !== 'function' || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  videoDialog.showModal();
  video.play().catch(() => {});
});

videoDialog.addEventListener('close', () => video.pause());

videoDialog.addEventListener('click', (event) => {
  if (event.target !== videoDialog) return;
  const bounds = videoDialog.getBoundingClientRect();
  const outside = event.clientX < bounds.left || event.clientX > bounds.right
    || event.clientY < bounds.top || event.clientY > bounds.bottom;
  if (outside) videoDialog.close();
});

const cbPhone = document.querySelector('#callback-telefono');
const cbTopic = document.querySelector('#callback-tema');
const cbBtn = document.querySelector('#callback-submit');
const cbStatus = document.querySelector('#callback-preview');
const cbConsent = document.querySelector('#callback-authorized');

if (cbPhone && cbBtn && cbStatus) {
  const messages = {
    invalid_request: 'Revisa el teléfono chileno, el tema y la autorización.',
    rate_limited: 'Alcanzaste el límite de solicitudes. Inténtalo más tarde.',
    not_scheduled: 'ALcubico no pudo programar esta llamada. Vuelve a solicitarla en unos minutos.',
  };
  let lastValues = '';
  let requestId;

  const enviarSolicitud = async () => {
    if (cbBtn.disabled) return;
    const telefono = (cbPhone.value || '').trim();
    const tema = cbTopic ? cbTopic.value : 'requerimiento';
    if (!telefono) {
      cbStatus.textContent = 'Ingresa tu teléfono (+56 9 XXXX XXXX) antes de enviar.';
      cbPhone.focus();
      return;
    }
    if (cbConsent && !cbConsent.checked) {
      cbStatus.textContent = 'Marca la autorización para poder llamarte.';
      cbConsent.focus();
      return;
    }
    const current = JSON.stringify({ telefono, tema });
    if (current !== lastValues) {
      requestId = crypto.randomUUID();
      lastValues = current;
    }
    cbBtn.disabled = true;
    cbBtn.textContent = 'Conectando...';
    cbStatus.textContent = 'Solicitando tu llamada...';
    try {
      const resp = await fetch('/api/contacto/llamada', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: telefono, topic: tema, authorized: true, requestId }),
        signal: AbortSignal.timeout(30000),
      });
      if (resp.status === 429) {
        cbStatus.textContent = messages.rate_limited;
        return;
      }
      const data = await resp.json().catch(() => ({}));
      if (resp.status === 202 && data.status === 'accepted') {
        cbStatus.textContent = 'Te llamamos al número que indicaste. Contesta tu teléfono.';
        cbPhone.value = '';
        cbConsent.checked = false;
        lastValues = '';
      } else if (resp.status === 202 && data.status === 'pending') {
        cbStatus.textContent = 'Recibimos tu solicitud. Si en un minuto no te llama ALcubico, vuelve a enviarla.';
      } else {
        cbStatus.textContent = messages[data.error] || 'No se pudo iniciar la llamada. Revisa el número e intenta nuevamente.';
        if (data.error === 'not_scheduled') lastValues = '';
      }
    } catch {
      cbStatus.textContent = 'Error de conexión con el servicio de llamadas. Intenta nuevamente.';
    } finally {
      cbBtn.disabled = false;
      cbBtn.textContent = 'Solicitar llamada';
    }
  };

  cbBtn.addEventListener('click', enviarSolicitud);
  cbPhone.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      enviarSolicitud();
    }
  });
}
