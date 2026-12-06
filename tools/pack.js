#!/usr/bin/env node
'use strict';

/** Empaqueta la aplicación React/Vite de AlCubico para staging estático. */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '..');
const distDir = path.join(root, 'dist');

function fail(message) {
  console.error(`pack: ${message}`);
  process.exit(1);
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function filesUnder(directory, prefix = '') {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const absolute = path.join(directory, entry.name);
    const relative = path.posix.join(prefix, entry.name);
    if (entry.isSymbolicLink()) fail(`no se admiten symlinks en dist: ${relative}`);
    return entry.isDirectory() ? filesUnder(absolute, relative) : [relative];
  });
}

function main() {
  if (!fs.existsSync(path.join(distDir, 'index.html'))) fail('no existe dist/index.html; ejecuta pnpm build primero');

  const files = filesUnder(distDir).filter((file) => file !== 'SHA256SUMS').sort();
  if (files.length === 0) fail('dist está vacío');
  const manifest = files.map((relative) => `${sha256(path.join(distDir, relative))}  ${relative}`).join('\n') + '\n';
  fs.writeFileSync(path.join(distDir, 'SHA256SUMS'), manifest, 'utf8');
  console.log(`pack: ${files.length} archivos Vite empaquetados en dist/; SHA256SUMS creado.`);
}

main();
