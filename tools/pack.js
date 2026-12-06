#!/usr/bin/env node
'use strict';

/**
 * WaterX — packaging.
 * Empaqueta site/ en dist/ agregando SHA256SUMS (manifest con SHA-256 por archivo).
 * NO deploya: solo prepara el artefacto que Jenkins archiva.
 * Sin dependencias externas: usa solo 'node:fs', 'node:crypto' y 'node:path'.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const root = path.resolve(__dirname, '..');
const srcDir = path.join(root, 'site');
const distDir = path.join(root, 'dist');

function fail(msg) {
  console.error('pack: ' + msg);
  process.exit(1);
}

function sha256(file) {
  const h = crypto.createHash('sha256');
  h.update(fs.readFileSync(file));
  return h.digest('hex');
}

function listFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isFile()) return [entry.name];
    if (!entry.isDirectory()) return [];
    return listFiles(path.join(dir, entry.name)).map((file) => `${entry.name}/${file}`);
  });
}

function main() {
  if (!fs.existsSync(srcDir)) fail('no existe site/');
  fs.rmSync(distDir, { recursive: true, force: true });
  fs.mkdirSync(distDir, { recursive: true });

  const files = listFiles(srcDir);
  if (files.length === 0) fail('site/ vacio');

  const sums = [];
  for (const f of files.sort()) {
    const from = path.join(srcDir, f);
    const to = path.join(distDir, f);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
    const hex = sha256(to);
    sums.push(`${hex}  ${f}`);
    console.log(`pack: ${f} -> dist/${f} (sha256 ${hex.slice(0, 12)}…)`);
  }

  const manifest = sums.join('\n') + '\n';
  fs.writeFileSync(path.join(distDir, 'SHA256SUMS'), manifest, 'utf8');
  console.log(`pack: manifest dist/SHA256SUMS (${sums.length} archivos)`);
  console.log('pack: listo (sin deploy).');
}

main();
