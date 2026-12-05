'use strict';

/**
 * WaterX — smoke del artefacto.
 * Si existe dist/ (salida de tools/pack.js) la valida contra SHA256SUMS y revisa
 * contenido mínimo; si no, cae a site/ (entorno local sin empaquetar).
 * Sale con codigo distinto de 0 si el artefacto está incompleto o corrupto.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const root = path.resolve(__dirname, '..');

function fail(msg) {
  console.error('smoke: FAIL ' + msg);
  process.exit(1);
}

function sha256(file) {
  const h = crypto.createHash('sha256');
  h.update(fs.readFileSync(file));
  return h.digest('hex');
}

function main() {
  const distDir = path.join(root, 'dist');
  const srcDir = path.join(root, 'site');
  const base = fs.existsSync(path.join(distDir, 'SHA256SUMS')) ? distDir : srcDir;
  if (base === distDir) {
    console.log('smoke: usando artefacto dist/');
  } else {
    console.log('smoke: dist/ no encontrado, usando site/ (modo local)');
  }

  // 1) archivos esperados
  const expected = ['index.html', 'styles.css', 'app.js'];
  for (const f of expected) {
    if (!fs.existsSync(path.join(base, f))) fail(`falta ${f} en ${base}`);
  }

  // 2) si hay manifest, verificar SHA-256 archivo por archivo
  const manifestPath = path.join(base, 'SHA256SUMS');
  if (base === distDir) {
    const lines = fs.readFileSync(manifestPath, 'utf8').split('\n').filter(Boolean);
    if (lines.length < expected.length) fail('SHA256SUMS incompleto');
    for (const line of lines) {
      const m = /^([0-9a-f]{64})  (.+)$/.exec(line);
      if (!m) fail(`linea de manifest invalida: ${JSON.stringify(line)}`);
      const [, hex, name] = m;
      const file = path.join(base, name);
      if (!fs.existsSync(file)) fail(`manifest lista archivo inexistente: ${name}`);
      if (sha256(file) !== hex) fail(`sha256 no coincide para ${name}`);
    }
    console.log(`smoke: ${lines.length} archivos verificados contra SHA256SUMS`);
  }

  // 3) contenido mínimo del HTML
  const html = fs.readFileSync(path.join(base, 'index.html'), 'utf8');
  for (const needle of ['lang="es"', 'data-case="C-202612-000001"', 'id="wa-btn"', 'id="sip-btn"', 'skip-link']) {
    if (!html.includes(needle)) fail(`index.html no contiene ${needle}`);
  }

  console.log('smoke: OK');
}

main();
