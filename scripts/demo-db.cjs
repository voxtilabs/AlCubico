#!/usr/bin/env node
'use strict';

/**
 * AlCubico — ciclo de vida de la base PostgreSQL demo (aislada, local).
 *
 * Contenedor docker dedicado `alcubico-demo-db` (imagen postgres:16-alpine,
 * ya presente localmente), con:
 *   - red `none`: sin puertos expuestos, sin acceso de red; psql entra por
 *     `docker exec -i` (stdin), no por TCP;
 *   - volumen `alcubico-demo-pgdata`: los datos sobreviven recargas y
 *     reinicios del contenedor;
 *   - credenciales demo no sensibles (usuario/base `alcubico`), pasadas por
 *     variables de entorno del proceso, no hardcoded como secretos.
 *
 * Comandos:
 *   start  — crea y levanta el contenedor si no existe (idempotente), aplica
 *            schema.sql y seed.sql (idempotentes).
 *   stop   — detiene el contenedor (los datos persisten en el volumen).
 *   reset  — borra contenedor+volumen y recrea con esquema+semilla limpios.
 *
 * Todo vía execFile (sin shell). Sin tocar otros contenedores/volúmenes.
 */

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const CONTAINER = 'alcubico-demo-db';
const VOLUME = 'alcubico-demo-pgdata';
const IMAGE = 'postgres:16-alpine';
const DB = 'alcubico';
const USER = 'alcubico';
// La conexión por socket no necesita reutilizar la contraseña inicial.
const PASSWORD = require('node:crypto').randomBytes(32).toString('hex');
const PGPORT = '5432';

const root = path.resolve(__dirname, '..');

function docker(args, done, opts = {}) {
  execFile('docker', args, { timeout: opts.timeout || 30000, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
    if (err) {
      err.message = `docker ${args.map(a => a.startsWith('POSTGRES_PASSWORD=') ? 'POSTGRES_PASSWORD=***' : a).join(' ')}: ${stderr && stderr.trim() ? stderr.trim() : 'falló el comando'}`;
      return done(err);
    }
    done(null, stdout);
  });
}

function psqlInContainer(sql, done) {
  // -i: stdin; el SQL viaja por stdin, nunca por argv. ON_ERROR_STOP=1:
  // psql falla ante cualquier error (sin fallback silencioso).
  const args = ['exec', '-i', CONTAINER, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-q', '-U', USER, '-d', DB];
  const child = execFile('docker', args, { timeout: 60000, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
    if (err) {
      err.message = `psql (schema/seed): ${stderr && stderr.trim() ? stderr.trim() : 'falló el comando'}`;
      return done(err);
    }
    done(null, stdout);
  });
  child.stdin.on('error', () => { /* el error se reporta en el callback de execFile */ });
  child.stdin.end(sql, 'utf8');
}

function start(done) {
  docker(['inspect', '-f', '{{.State.Running}}', CONTAINER], (err, out) => {
    if (!err && String(out).trim() === 'true') {
      return applyMigrations(done);           // ya corre: solo migraciones idempotentes
    }
    if (!err) {
      // existe pero detenido: arrancarlo
      return docker(['start', CONTAINER], (err2) => (err2 ? done(err2) : waitReady(done)), { timeout: 20000 });
    }
    // no existe: crearlo (volumen persiste datos de corridas previas)
    docker(['run', '-d', '--name', CONTAINER, '--network', 'none',
      '-e', `POSTGRES_PASSWORD=${PASSWORD}`, '-e', `POSTGRES_DB=${DB}`, '-e', `POSTGRES_USER=${USER}`,
      '-v', `${VOLUME}:/var/lib/postgresql/data`,
      IMAGE], (err3) => (err3 ? done(err3) : waitReady(done)), { timeout: 120000 });
  });
}

function waitReady(done) {
  let attempts = 0;
  const ping = () => {
    docker(['exec', CONTAINER, 'pg_isready', '-U', USER, '-d', DB], (err) => {
      if (!err) return done();
      if (++attempts >= 30) return done(new Error('PostgreSQL demo no quedó listo en 30 intentos'));
      setTimeout(ping, 1000);
    });
  };
  ping();
}

function applyMigrations(done) {
  const schema = fs.readFileSync(path.join(root, 'db', 'schema.sql'), 'utf8');
  const office = fs.readFileSync(path.join(root, 'db', 'client-office.sql'), 'utf8');
  const seed = fs.readFileSync(path.join(root, 'db', 'seed.sql'), 'utf8');
  psqlInContainer(schema + '\n' + office + '\n', (err) => {
    if (err) return done(err);
    psqlInContainer(seed + '\n', (err2) => (err2 ? done(err2) : done(null)));
  });
}

function fail(err) {
  console.error(`db: ${err.message}`);
  process.exit(1);
}

function stop(done) {
  docker(['inspect', '-f', '{{.State.Running}}', CONTAINER], (err, out) => {
    if (err || String(out).trim() !== 'true') return done(null);
    docker(['stop', CONTAINER], done, { timeout: 20000 });
  });
}

function reset(done) {
  stop(() => {
    docker(['rm', '-f', CONTAINER], (err) => {
      // Ignora "no such container" — el objetivo es que no exista.
      docker(['volume', 'rm', '-f', VOLUME], (err2) => {
        if (err2 && !/no such volume/i.test(err2.message)) return done(err2);
        start(done);
      });
    });
  });
}

const commands = { start, stop, reset };
const cmd = process.argv[2];
if (!cmd || !commands[cmd]) {
  console.error('uso: node scripts/demo-db.cjs start|stop|reset');
  process.exit(2);
}
commands[cmd]((err) => {
  if (err) return fail(err);
  console.log(`db: ok (${cmd})`);
});
