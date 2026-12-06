'use strict';

const { readFileSync, writeFileSync } = require('node:fs');
const { resolve } = require('node:path');

const preview = /  <div class="callback-body" role="group" aria-labelledby="callback-title" aria-describedby="callback-preview">[\s\S]*?<\/details>/g;

const form = `  <form id="callback-form" class="callback-body" method="post" action="/demo-alcubico/api/contacto/llamada" aria-labelledby="callback-title">
    <div class="callback-fields">
      <div class="callback-field">
        <label for="callback-telefono">Tu teléfono</label>
        <input id="callback-telefono" name="phone" type="tel" inputmode="tel" autocomplete="tel" maxlength="32" placeholder="+56 9 XXXX XXXX" required>
      </div>
      <div class="callback-field">
        <label for="callback-tema">¿Sobre qué quieres hablar?</label>
        <select id="callback-tema" name="topic" required>
          <option value="boleta">Mi boleta o factura</option>
          <option value="lectura">La lectura de mi medidor</option>
          <option value="requerimiento">Un requerimiento</option>
        </select>
      </div>
    </div>
    <label class="callback-consent"><input type="checkbox" name="authorized" required> Autorizo a ALcubico a llamarme a este número para atender mi consulta.</label>
    <div class="callback-actions">
      <button type="submit" id="callback-submit" disabled>Enviar solicitud</button>
      <p id="callback-status" role="status" aria-live="polite"></p>
    </div>
    <noscript><p>Activa JavaScript en el navegador para solicitar la llamada.</p></noscript>
  </form>
</details>`;

const controls = `  <style>
    .callback-card .callback-consent { display: flex; gap: .55rem; align-items: flex-start; margin: .9rem 0; }
    .callback-card .callback-consent input[type="checkbox"] { width: auto; min-width: auto; min-height: auto; margin: .22em 0 0; }
    .callback-card #callback-submit:not(:disabled) { cursor: pointer; background: var(--blue, #3344ce); color: var(--white, #fff); }
  </style>
  <script src="contacto-llamada.js" defer></script>
`;

function installContactForm(source) {
  if (!source.includes('No se guardan datos ni se realizan llamadas.') || source.includes('id="callback-form"') ||
    [...source.matchAll(preview)].length !== 1 || !source.includes('</head>')) {
    throw new Error('El formulario actual difiere de la vista previa esperada');
  }
  return source.replace(preview, form).replace('</head>', controls + '</head>');
}

if (require.main === module) {
  const [source, dest] = process.argv.slice(2);
  if (!source || !dest || resolve(source) === resolve(dest)) throw new Error('Indica el HTML original y un archivo de salida diferente');
  writeFileSync(dest, installContactForm(readFileSync(source, 'utf8')), { flag: 'wx' });
}

module.exports = { installContactForm };
