'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { crearCasos } = require('../lib/caso.ts');
test('caso: abrir por WhatsApp y continuar por SIP es el MISMO caso', () => {
  const c = crearCasos();
  const a = c.abrir({accountId:'WX-1', subject:'Lectura ilegible', canal:'whatsapp', actor:'customer'});
  const b = c.abrir({accountId:'WX-1', subject:'Lectura ilegible', canal:'sip', actor:'agent'});
  assert.equal(a.caseId, b.caseId, 'no debe crear un segundo caso');
  assert.ok(b.events.length >= 2);
});
test('caso: nota sin verificar identidad se rechaza', () => {
  const c = crearCasos();
  const a = c.abrir({accountId:'WX-1', subject:'x', canal:'whatsapp', actor:'customer'});
  assert.throws(() => c.agregarNota(a.caseId, {canal:'sip', actor:'agent', nota:'hola', verificado:false}), e => e.code==='no_verificado');
  assert.ok(c.agregarNota(a.caseId, {canal:'sip', actor:'agent', nota:'hola', verificado:true}));
});
test('caso: nota repetida no se duplica', () => {
  const c = crearCasos();
  const a = c.abrir({accountId:'WX-1', subject:'x', canal:'whatsapp', actor:'customer'});
  c.agregarNota(a.caseId, {canal:'sip', actor:'agent', nota:'misma', verificado:true});
  const dup = c.agregarNota(a.caseId, {canal:'sip', actor:'agent', nota:'misma', verificado:true});
  assert.equal(dup.agregado, false);
});

// ---- Regresiones (bugs encontrados por revisión adversarial) ----

test('regresion: caseId cumple el patron C-YYYYMM-NNNNNN del contrato', () => {
  const c = crearCasos();
  const a = c.abrir({accountId:'WX-1', subject:'Lectura ilegible', canal:'whatsapp', actor:'customer'});
  assert.match(a.caseId, /^C-\d{6}-\d{6}$/, 'formato C-YYYYMM-NNNNNN');
});

test('regresion: caseId determinista (sin random)', () => {
  const c1 = crearCasos();
  const c2 = crearCasos();
  const a = c1.abrir({accountId:'WX-1', subject:'Fuga en medidor', canal:'whatsapp', actor:'customer'});
  const b = c2.abrir({accountId:'WX-1', subject:'Fuga en medidor', canal:'sip', actor:'agent'});
  // La fecha de apertura es "ahora"; determinismo estricto entre instancias
  // requiere congelar el reloj: probamos determinismo dentro de la misma
  // instancia comparando la clave normalizada.
  const a2 = c1.abrir({accountId:'WX-1', subject:'fuga   en MEDIDOR', canal:'web', actor:'x'});
  assert.equal(a.caseId, a2.caseId, 'mismo (accountId, subject normalizado) -> mismo caso');
  // subject distinto -> otro caso
  const d = c1.abrir({accountId:'WX-1', subject:'Otro tema', canal:'web', actor:'x'});
  assert.notEqual(a.caseId, d.caseId);
  // cuenta distinta -> otro caso
  const e = c1.abrir({accountId:'WX-2', subject:'Fuga en medidor', canal:'web', actor:'x'});
  assert.notEqual(a.caseId, e.caseId);
});

test('regresion: subject normalizado en la clave (mayusculas/espacios no crean otro caso)', () => {
  const c = crearCasos();
  const a = c.abrir({accountId:'WX-1', subject:'  Lectura   ILEGIBLE ', canal:'whatsapp', actor:'customer'});
  const b = c.abrir({accountId:'WX-1', subject:'lectura ilegible', canal:'sip', actor:'agent'});
  assert.equal(a.caseId, b.caseId, 'el mismo tema con otro formato NO crea otro caso');
  assert.equal(c.listar('WX-1').length, 1);
});

test('regresion: reabrir tema con status distinto de open NO crea otro caso', () => {
  const c = crearCasos();
  const a = c.abrir({accountId:'WX-1', subject:'Lectura ilegible', canal:'whatsapp', actor:'customer'});
  a.status = 'in_progress'; // el caso ya no esta open
  const b = c.abrir({accountId:'WX-1', subject:'lectura ilegible', canal:'sip', actor:'agent'});
  assert.equal(a.caseId, b.caseId, 'unicidad sin importar status');
  assert.equal(c.listar('WX-1').length, 1);
  assert.ok(b.events.some(e => e.kind === 'case_opened_again'));
});

test('regresion: reabrir tema cerrado reutiliza el mismo caseId', () => {
  const c = crearCasos();
  const a = c.abrir({accountId:'WX-1', subject:'Fuga', canal:'whatsapp', actor:'customer'});
  a.status = 'closed';
  const b = c.abrir({accountId:'WX-1', subject:'  FUGA  ', canal:'web', actor:'operario'});
  assert.equal(a.caseId, b.caseId);
  assert.equal(c.listar('WX-1').length, 1);
});

test('regresion: subjects distintos si son temas distintos', () => {
  const c = crearCasos();
  const a = c.abrir({accountId:'WX-1', subject:'Lectura ilegible', canal:'web', actor:'x'});
  const b = c.abrir({accountId:'WX-1', subject:'Cargo alto', canal:'web', actor:'x'});
  assert.notEqual(a.caseId, b.caseId);
  assert.equal(c.listar('WX-1').length, 2);
});

test('regresion: caseId sin colision de concatenacion', () => {
  // (accountId='AB', subject='X') vs ('A', 'BX'): claves normalizadas
  // distintas -> caseIds distintos.
  const c = crearCasos();
  const a = c.abrir({accountId:'AB', subject:'X', canal:'web', actor:'x'});
  const b = c.abrir({accountId:'A', subject:'BX', canal:'web', actor:'x'});
  assert.notEqual(a.caseId, b.caseId);
  assert.equal(c.listar('AB').length, 1);
  assert.equal(c.listar('A').length, 1);
});
