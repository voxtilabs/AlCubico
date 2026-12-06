'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { leerDial } = require('../lib/dial.js');
test('dial: digitos negros confiables + segundo metodo -> valor validado', () => {
  const r = leerDial([{pos:3,valor:8,color:'negro',confiable:true},{pos:1,valor:1,color:'negro',confiable:true},{pos:2,valor:2,color:'negro',confiable:true},{pos:4,valor:5,color:'rojo',confiable:true}], {alternativa: 128});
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

// ---- Regresiones (bugs encontrados por revisión adversarial) ----

test('regresion: sin segundo metodo NO valida (falta_segundo_metodo)', () => {
  const d = [{pos:1,valor:1,color:'negro',confiable:true},{pos:2,valor:2,color:'negro',confiable:true}];
  // Sin opciones (antes: validada con un solo método)
  const r0 = leerDial(d);
  assert.equal(r0.estado, 'revision');
  assert.equal(r0.valorM3, null);
  assert.ok(r0.motivos.includes('falta_segundo_metodo'));
  // alternativa:null tambien se considera sin segunda fuente
  const r1 = leerDial(d, {alternativa: null});
  assert.equal(r1.estado, 'revision');
  assert.ok(r1.motivos.includes('falta_segundo_metodo'));
  // alternativa:undefined igual
  const r2 = leerDial(d, {alternativa: undefined});
  assert.equal(r2.estado, 'revision');
  assert.ok(r2.motivos.includes('falta_segundo_metodo'));
});

test('regresion: dos metodos coincidentes -> validada', () => {
  const d = [{pos:1,valor:1,color:'negro',confiable:true},{pos:2,valor:2,color:'negro',confiable:true}];
  const r = leerDial(d, {alternativa: 12});
  assert.equal(r.estado, 'validada');
  assert.equal(r.valorM3, 12);
});

test('regresion: alternativa como array de digitos (segundo OCR)', () => {
  const d = [{pos:1,valor:1,color:'negro',confiable:true},{pos:2,valor:2,color:'negro',confiable:true}];
  const r = leerDial(d, {alternativa: [{valor:1,confiable:true},{valor:2,confiable:true}]});
  assert.equal(r.estado, 'validada');
  assert.equal(r.valorM3, 12);
  // No coincide -> revision
  const r2 = leerDial(d, {alternativa: [{valor:1,confiable:true},{valor:9,confiable:true}]});
  assert.equal(r2.estado, 'revision');
  assert.ok(r2.motivos.includes('sin_acuerdo_ocr'));
});

test('regresion: digito negro SIN color cuenta (no desaparece)', () => {
  const d = [{pos:1,valor:1,color:'negro',confiable:true},{pos:2,valor:2,confiable:true}];
  const r = leerDial(d, {alternativa: 12});
  assert.equal(r.estado, 'validada');
  assert.equal(r.valorM3, 12, 'el digito sin color debe entrar al valor');
});

test('regresion: digito con color DESCONOCIDO cuenta (no desaparece)', () => {
  const d = [{pos:1,valor:1,color:'negro',confiable:true},{pos:2,valor:2,color:'azul',confiable:true}];
  const r = leerDial(d, {alternativa: 12});
  assert.equal(r.estado, 'validada');
  assert.equal(r.valorM3, 12, 'color desconocido no puede excluir el digito en silencio');
});

test('regresion: digito negro con valor null confiable -> revision', () => {
  const d = [
    {pos:1,valor:1,color:'negro',confiable:true},
    {pos:2,valor:null,color:'negro',confiable:true}
  ];
  const r = leerDial(d, {alternativa: 12});
  assert.equal(r.estado, 'revision');
  assert.equal(r.valorM3, null);
});

test('regresion: digito negro confiable:false -> revision', () => {
  const d = [
    {pos:1,valor:1,color:'negro',confiable:true},
    {pos:2,valor:2,color:'negro',confiable:false}
  ];
  const r = leerDial(d, {alternativa: 12});
  assert.equal(r.estado, 'revision');
  assert.equal(r.valorM3, null);
  assert.ok(r.motivos.some(m => /^no_confiable/.test(m)));
});

test('regresion: posicion faltante en la secuencia -> posiciones_invalidas', () => {
  // posiciones 1 y 3 (falta la 2): antes se armaba 13 en silencio.
  const d = [
    {pos:1,valor:1,color:'negro',confiable:true},
    {pos:3,valor:3,color:'negro',confiable:true}
  ];
  const r = leerDial(d, {alternativa: 13});
  assert.equal(r.estado, 'revision');
  assert.ok(r.motivos.includes('posiciones_invalidas'));
});

test('regresion: posicion repetida -> posiciones_invalidas', () => {
  const d = [
    {pos:1,valor:1,color:'negro',confiable:true},
    {pos:1,valor:2,color:'negro',confiable:true}
  ];
  const r = leerDial(d, {alternativa: 12});
  assert.equal(r.estado, 'revision');
  assert.ok(r.motivos.includes('posiciones_invalidas'));
});

test('regresion: posicion 0 o invalida -> posiciones_invalidas', () => {
  const d = [{pos:0,valor:1,color:'negro',confiable:true}];
  const r = leerDial(d, {alternativa: 1});
  assert.equal(r.estado, 'revision');
  assert.ok(r.motivos.includes('posiciones_invalidas'));
});

test('regresion: valor numerico como alternativa sigue funcionando', () => {
  const d = [{pos:1,valor:1,color:'negro',confiable:true},{pos:2,valor:2,color:'negro',confiable:true}];
  const r = leerDial(d, {alternativa: 12.0});
  assert.equal(r.estado, 'validada');
  assert.equal(r.valorM3, 12);
});
