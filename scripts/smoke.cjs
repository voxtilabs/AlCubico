'use strict';

/** Smoke del bundle Vite: manifiesto íntegro y puntos de entrada accesibles. */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const root = path.resolve(__dirname, '..');
const distDir = path.join(root, 'dist');

function fail(message) {
  console.error(`smoke: FAIL ${message}`);
  process.exit(1);
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function main() {
  const manifestPath = path.join(distDir, 'SHA256SUMS');
  if (!fs.existsSync(manifestPath)) fail('falta dist/SHA256SUMS; ejecuta node tools/pack.js');
  const lines = fs.readFileSync(manifestPath, 'utf8').split('\n').filter(Boolean);
  if (lines.length < 3) fail('manifest incompleto');

  const verified = new Set();
  for (const line of lines) {
    const match = /^([0-9a-f]{64})  (.+)$/.exec(line);
    if (!match) fail(`línea de manifest inválida: ${JSON.stringify(line)}`);
    const [, expectedHash, relative] = match;
    const file = path.resolve(distDir, relative);
    if (!file.startsWith(`${distDir}${path.sep}`)) fail(`ruta fuera de dist: ${relative}`);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) fail(`falta artefacto: ${relative}`);
    if (sha256(file) !== expectedHash) fail(`sha256 no coincide: ${relative}`);
    verified.add(relative);
  }

  const html = fs.readFileSync(path.join(distDir, 'index.html'), 'utf8');
  for (const marker of ['lang="es"', 'id="root"', '<title>ALcubico ', '/assets/']) {
    if (!html.includes(marker)) fail(`index.html no incluye ${marker}`);
  }
  const assets = fs.readdirSync(path.join(distDir, 'assets'));
  if (!assets.some((name) => name.endsWith('.js')) || !assets.some((name) => name.endsWith('.css'))) {
    fail('faltan bundles JS/CSS de Vite');
  }
  const styles = assets.filter((name) => name.endsWith('.css'))
    .map((name) => fs.readFileSync(path.join(distDir, 'assets', name), 'utf8')).join('\n');
  for (const selector of ['.admin-case-row', '.admin-thread', '.al3-access']) {
    if (!styles.includes(selector)) fail(`falta estilo crítico: ${selector}`);
  }
  if (!verified.has('diafragma.svg')) fail('falta el diafragma del acceso');
  const fontUrls = [...styles.matchAll(/url\(["']?\/(?:[\w-]+\/)*(assets\/[\w.-]+\.woff2)["']?\)/g)];
  for (const prefix of ['instrumentsans-', 'jetbrainsmono-']) {
    if (!fontUrls.some(([, relative]) => relative.startsWith(`assets/${prefix}`) && verified.has(relative))) {
      fail(`falta fuente local verificada en el CSS: ${prefix}`);
    }
  }
  console.log(`smoke: ${lines.length} artefactos Vite verificados; React entry y assets presentes`);
}

main();
