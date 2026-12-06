'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { crearCasos } = require('../lib/caso.js');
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
