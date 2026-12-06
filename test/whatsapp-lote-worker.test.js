'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {iniciarConsumo}=require('../integrations/whatsapp/lotes.cjs');
const {setTimeout:delay}=require('node:timers/promises');
async function exercise(overrides={}) {
  const history=[];const events=[{accountId:'acct',conversationId:'chat',text:'Hola',attachments:[]},{accountId:'acct',conversationId:'chat',text:'',attachments:[{type:'audio'}]},{accountId:'acct',conversationId:'chat',text:'¿Qué significa?',attachments:[{type:'file'}]}];
  let claimed=false;
  const batch={id:'batch',token:'lease',attempt:1,events};
  const cola={claimReady:async()=>claimed?null:(claimed=true,batch), renew:async()=>true, ack:async()=>{history.push('ack');return true;}, fail:async()=>{history.push('fail');return true;},retry:async()=>{history.push('retry');return true;},...overrides.cola};
  const stop=iniciarConsumo({cola,config:{accountId:'acct',conversationId:'chat'},intervalMs:2,preparar:async a=>a[0].type==='audio'?'Transcripción de prueba':'Contenido del documento', chat:async()=>assert.fail('DeepSeek no procesa lotes de voz'), chatAudio:async text=>{history.push(text);return 'respuesta';},send:async (event,text)=>history.push(['sent',event,text]),...overrides.worker});
  try { for(let n=0;n<100&&!history.includes('ack')&&!history.includes('fail')&&!history.includes('retry');n++) await delay(3); }
  finally { await stop(); }
  return history;
}
test('un lote de texto, voz y documento da una sola respuesta al mismo hilo',async()=>{
  const h=await exercise();assert.equal(h[0],'Hola\n\nTranscripción de prueba\n\n¿Qué significa?\n\nContenido del documento');assert.equal(h.length,3);assert.equal(h[1][1].conversationId,'chat');assert.match(h[1][1].messageKey,/^[0-9a-f]{64}$/);assert.equal(h[2],'ack');
});
test('un fallo del modelo se reintenta, un envío incierto no',async()=>{
 assert.deepEqual(await exercise({worker:{chatAudio:async()=>{throw Error()}}}),['retry']);
 const h=await exercise({worker:{send:async()=>{throw Error()}}});assert.ok(h.includes('fail'));assert.ok(!h.includes('retry'));
});
