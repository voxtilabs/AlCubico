'use strict';

/**
 * Tests de lib/identidad.js — verificación de identidad por OTP.
 * Deterministas: se inyectan `ahora` y `random`.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const { crearIdentidad } = require('../lib/identidad.ts');

const CONTACTO = '+525512345678';
const TTL = 5 * 60 * 1000;

/** Reloj falso controlable. */
function reloj(inicial) {
  let t = inicial || 1_000_000;
  return {
    ahora: () => t,
    avanzar: (ms) => { t += ms; }
  };
}

/** RNG falso: consume la lista dada y luego repite el último valor. */
function rng(valores) {
  let i = 0;
  return () => {
    const v = i < valores.length ? valores[i] : valores[valores.length - 1];
    i += 1;
    return v;
  };
}

function crear(opts) {
  const o = opts || {};
  return crearIdentidad({
    ahora: o.ahora,
    random: o.random || rng([0.0]),
    ttlMs: o.ttlMs || TTL,
    maxIntentos: o.maxIntentos || 3,
    longitud: o.longitud || 6
  });
}

test('solicitar: devuelve codigo de la longitud pedida', () => {
  const clock = reloj();
  const inst = crear({ ahora: clock.ahora, longitud: 6 });
  const r = inst.solicitar(CONTACTO);

  assert.equal(r.contacto, CONTACTO);
  assert.equal(typeof r.codigo, 'string');
  assert.equal(r.codigo.length, 6);
  assert.match(r.codigo, /^[0-9]{6}$/);
  assert.equal(r.expiraEn, clock.ahora() + TTL);
});

test('solicitar: respeta longitud personalizada (4)', () => {
  const clock = reloj();
  const inst = crear({ ahora: clock.ahora, longitud: 4 });
  const r = inst.solicitar(CONTACTO);
  assert.equal(r.codigo.length, 4);
  assert.match(r.codigo, /^[0-9]{4}$/);
});

test('verificar: codigo correcto -> ok + token', () => {
  const clock = reloj();
  // random determinista -> codigo "012345"
  const inst = crear({ ahora: clock.ahora, random: rng([0.0, 0.1, 0.2, 0.3, 0.4, 0.5]) });
  const { codigo } = inst.solicitar(CONTACTO);

  assert.equal(codigo, '012345');
  const r = inst.verificar(CONTACTO, codigo);
  assert.equal(r.ok, true);
  assert.equal(typeof r.token, 'string');
  assert.ok(r.token.length > 0);
});

test('verificar: codigo incorrecto -> invalido', () => {
  const clock = reloj();
  // random determinista -> codigo "012345" (distinto del que probamos).
  const inst = crear({ ahora: clock.ahora, random: rng([0.0, 0.1, 0.2, 0.3, 0.4, 0.5]) });
  const { codigo } = inst.solicitar(CONTACTO);
  assert.equal(codigo, '012345');

  const r = inst.verificar(CONTACTO, '543210');
  assert.equal(r.ok, false);
  assert.equal(r.razon, 'invalido');
});

test('verificar: sin solicitud -> sin_solicitud', () => {
  const clock = reloj();
  const inst = crear({ ahora: clock.ahora });
  const r = inst.verificar('+525500000000', '123456');
  assert.deepEqual(r, { ok: false, razon: 'sin_solicitud' });
});

test('verificar: expirado -> expirado', () => {
  const clock = reloj();
  const inst = crear({ ahora: clock.ahora });
  const { codigo } = inst.solicitar(CONTACTO);

  clock.avanzar(TTL); // exactamente en el borde expira
  const r = inst.verificar(CONTACTO, codigo);
  assert.deepEqual(r, { ok: false, razon: 'expirado' });
});

test('verificar: 3 intentos malos -> intentos_agotados y el correcto ya no sirve', () => {
  const clock = reloj();
  const inst = crear({ ahora: clock.ahora, maxIntentos: 3 });
  const { codigo } = inst.solicitar(CONTACTO);

  const malo = codigo === '000000' ? '111111' : '000000';

  assert.deepEqual(inst.verificar(CONTACTO, malo), { ok: false, razon: 'invalido' });
  assert.deepEqual(inst.verificar(CONTACTO, malo), { ok: false, razon: 'invalido' });
  assert.deepEqual(inst.verificar(CONTACTO, malo), { ok: false, razon: 'intentos_agotados' });

  // Aun con el codigo correcto, la solicitud esta bloqueada.
  assert.deepEqual(inst.verificar(CONTACTO, codigo), { ok: false, razon: 'intentos_agotados' });
});

test('verificar: OTP de un solo uso (segundo uso -> sin_solicitud)', () => {
  const clock = reloj();
  const inst = crear({ ahora: clock.ahora });
  const { codigo } = inst.solicitar(CONTACTO);

  assert.equal(inst.verificar(CONTACTO, codigo).ok, true);
  assert.deepEqual(inst.verificar(CONTACTO, codigo), { ok: false, razon: 'sin_solicitud' });
});

test('autorizado: token valido -> { contacto, expiraEn }', () => {
  const clock = reloj();
  const inst = crear({ ahora: clock.ahora });
  const { codigo } = inst.solicitar(CONTACTO);
  const { token } = inst.verificar(CONTACTO, codigo);

  const sesion = inst.autorizado(token);
  assert.ok(sesion);
  assert.equal(sesion.contacto, CONTACTO);
  assert.equal(sesion.expiraEn, clock.ahora() + TTL);
});

test('autorizado: token expirado -> null', () => {
  const clock = reloj();
  const inst = crear({ ahora: clock.ahora });
  const { codigo } = inst.solicitar(CONTACTO);
  const { token } = inst.verificar(CONTACTO, codigo);

  clock.avanzar(TTL);
  assert.equal(inst.autorizado(token), null);
});

test('autorizado: token revocado -> null', () => {
  const clock = reloj();
  const inst = crear({ ahora: clock.ahora });
  const { codigo } = inst.solicitar(CONTACTO);
  const { token } = inst.verificar(CONTACTO, codigo);

  assert.equal(inst.revocar(token), true);
  assert.equal(inst.autorizado(token), null);
  assert.equal(inst.revocar(token), false); // ya no existe
});

test('autorizado: token invalido/ausente -> null', () => {
  const clock = reloj();
  const inst = crear({ ahora: clock.ahora });
  assert.equal(inst.autorizado('no-existe'), null);
  assert.equal(inst.autorizado(''), null);
  assert.equal(inst.autorizado(null), null);
  assert.equal(inst.autorizado(123), null);
});

test('seguridad: el store NO contiene el codigo en claro', () => {
  const clock = reloj();
  const inst = crear({ ahora: clock.ahora });
  const { codigo } = inst.solicitar(CONTACTO);

  const estado = inst._debug();
  const serializado = JSON.stringify(estado);

  assert.ok(!serializado.includes(codigo), 'el store no debe exponer el codigo');
  // El hash guardado debe ser sha256(codigo).
  const esperado = crypto.createHash('sha256').update(codigo, 'utf8').digest('hex');
  assert.equal(estado.solicitudes[0].hash, esperado);
  assert.equal(estado.solicitudes[0].intentos, 0);
});

test('seguridad: token es hash opaco, no el contacto en claro', () => {
  const clock = reloj();
  const inst = crear({ ahora: clock.ahora });
  const { codigo } = inst.solicitar(CONTACTO);
  const { token } = inst.verificar(CONTACTO, codigo);

  assert.match(token, /^[0-9a-f]{64}$/);
  assert.ok(!token.includes(CONTACTO));
});

test('solicitar: contacto vacio -> lanza invalido', () => {
  const clock = reloj();
  const inst = crear({ ahora: clock.ahora });
  assert.throws(() => inst.solicitar(''), (e) => e.code === 'invalido');
  assert.throws(() => inst.solicitar(null), (e) => e.code === 'invalido');
});

test('determinismo: misma secuencia de random -> mismo codigo', () => {
  const clock = reloj();
  const valores = [0.7, 0.1, 0.9, 0.3, 0.0, 0.5];
  const a = crear({ ahora: clock.ahora, random: rng(valores.slice()) }).solicitar(CONTACTO);
  const b = crear({ ahora: clock.ahora, random: rng(valores.slice()) }).solicitar(CONTACTO);
  assert.equal(a.codigo, b.codigo);
});
