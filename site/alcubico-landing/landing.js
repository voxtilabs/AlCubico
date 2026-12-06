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

if (cbPhone && cbBtn && cbStatus) {
  const enviarSolicitud = async () => {
    const telefono = (cbPhone.value || '').trim();
    const tema = cbTopic ? cbTopic.value : 'Consulta general';
    if (!telefono) {
      cbStatus.textContent = 'Ingresa tu teléfono (+56 9 XXXX XXXX) antes de enviar.';
      cbPhone.focus();
      return;
    }
    cbBtn.disabled = true;
    cbBtn.textContent = 'Conectando...';
    cbStatus.textContent = 'Iniciando llamada con Al Cúbico...';
    try {
      const resp = await fetch('/api/callback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ telefono, tema })
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.ok) {
        cbStatus.textContent = data.message || 'No se pudo iniciar la llamada. Revisa el número e intenta nuevamente.';
      } else {
        cbStatus.textContent = `Llamando ahora al ${data.numero} por "${data.tema}". Contesta tu teléfono.`;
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
