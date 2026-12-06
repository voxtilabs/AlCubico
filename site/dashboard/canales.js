// The operational script replaces the case rows on each refresh. Reapply the local view afterwards.
const container = document.querySelector('#cases-container');
const note = document.querySelector('.empty-note');
const buttons = [...document.querySelectorAll('[data-channel]')];
let channel = 'todos';
const patterns = { whatsapp: /whatsapp/i, sip: /\bsip\b/i, lecturas: /telemetr|lectura|esp32|medidor|\bocr\b/i };
function paint() {
  const rows = [...container.querySelectorAll('.case-row')];
  let count = 0;
  for (const row of rows) {
    const tags = (row.querySelector('.case-sub')?.textContent || '').split('Canales:').pop();
    row.hidden = channel !== 'todos' && !patterns[channel].test(tags);
    if (!row.hidden) count++;
  }
  container.hidden = count === 0;
  note.hidden = count !== 0;
  note.querySelector('strong').textContent = rows.length ? 'Sin casos en este canal' : 'Aún no hay casos';
  note.querySelector('span').textContent = rows.length ? 'Selecciona Todos para volver a la bandeja completa.' : 'Los mensajes, llamadas y lecturas aparecerán aquí al recibir el primer evento.';
}
buttons.forEach(button => button.addEventListener('click', () => {
  channel = button.dataset.channel;
  buttons.forEach(item => item.setAttribute('aria-pressed', String(item === button)));
  paint();
}));
new MutationObserver(paint).observe(container, { childList:true, subtree:true, characterData:true });
paint();
