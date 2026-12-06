'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { leerDial } = require('../lib/dial.js');
test('dial: digitos negros confiables -> valor validado', () => {
  const r = leerDial([{pos:3,valor:8,color:'negro',confiable:true},{pos:1,valor:1,color:'negro',confiable:true},{pos:2,valor:2,color:'negro',confiable:true},{pos:4,valor:5,color:'rojo',confiable:true}]);
  assert.equal(r.estado, 'validada');
  assert.equal(r.valorM3, 128); // el rojo NO entra
});
test('dial: digito tapado -> revision, sin adivinar', () => {
  const r = leerDial([{pos:1,valor:1,color:'negro',confiable:true},{pos:2,valor:null,color:'negro',confiable:false}]);
  assert.equal(r.estado, 'revision');
  assert.equal(r.valorM3, null);
});
test('dial: dos metodos no coinciden -> revision', () => {
  const d = [{pos:1,valor:1,color:'negro',confiable:true},{pos:2,valor:2,color:'negro',confiable:true}];
  const r = leerDial(d, {alternativa: 99});
  assert.equal(r.estado, 'revision');
  assert.ok(r.motivos.includes('sin_acuerdo_ocr'));
});
