'use strict';
const { createHash } = require('node:crypto');

function iniciarConsumo({ cola, config, preparar, chat, chatAudio, send, omni, report = () => {}, intervalMs = 500, concurrency = 2 }) {
  const active = new Set();
  let stopped = false, tick;
  async function run(batch) {
    try {
      const first = batch.events[0];
      if (!first || batch.events.some(e => e.accountId !== config.accountId || e.conversationId !== config.conversationId)) {
        await cola.fail(batch); return;
      }
      const parts = []; let history = []; let linked = false; let facts;
      for (const e of batch.events) {
        if (!(await cola.renew(batch))) return;
        const before=parts.length;
        if (e.text) parts.push(e.text);
        if (e.attachments.length) {
          try { parts.push(await preparar(e.attachments, { ...config, platformMessageId:e.platformMessageId, conversationId:e.conversationId })); }
          catch { parts.push('[No se pudo leer este adjunto. Pide que lo reenvíe o describa.]'); }
        }
        if(omni){
          const fragment=parts.slice(before).filter(Boolean).join('\n').slice(0,16000);
          if(fragment){const ctx=await omni.inbound({sourceAccount:e.accountId,sourceChat:e.conversationId,sourceMessage:e.platformMessageId || e.messageKey,at:e.sentAt,text:fragment});
            linked=ctx.linked; facts=linked?ctx.facts:undefined; history=ctx.linked && Array.isArray(ctx.history)?ctx.history:[];}
        }
      }
      if (!(await cola.renew(batch))) return;
      const message = parts.filter(Boolean).join('\n\n').slice(0,16000);
      let reply;
      const contieneAudio = batch.events.some(e => e.attachments.some(a => a.type === 'audio' || /^audio\//i.test(a.mimeType || '')));
      try { reply=await (contieneAudio ? chatAudio : chat)(message, linked ? history : undefined, facts); }
      catch { if (batch.attempt < 3) await cola.retry(batch,{delayMs:2000}); else await cola.fail(batch); report('model_failed'); return; }
      if (!(await cola.renew(batch))) return;
      const messageKey=createHash('sha256').update(`wa-batch:${batch.id}`).digest('hex');
      let receipt;
      try { receipt = await send({conversationId:first.conversationId,messageKey},reply); }
      catch { await cola.fail(batch); report('send_unconfirmed'); return; }
      if(omni && linked){try{await omni.outbound({sourceAccount:first.accountId,sourceChat:first.conversationId,sourceMessage:receipt,at:new Date().toISOString(),text:reply});}
        catch{await cola.fail(batch);report('sent_not_recorded');return;}}
      if(await cola.ack(batch)) report('batch_sent');
    } catch { report('batch_processing_failed'); }
  }
  async function pump() {
    try {
      while (!stopped && active.size < concurrency) {
        const batch=await cola.claimReady(); if (!batch) break;
        const p=run(batch).finally(()=>active.delete(p)); active.add(p);
      }
    } catch { report('queue_unavailable'); }
  }
  const timer=setInterval(()=>{ if(!tick && !stopped) tick=pump().finally(()=>{tick=undefined;}); },intervalMs);
  return async ()=>{ stopped=true;clearInterval(timer);await tick;await Promise.allSettled(active); };
}
module.exports={ iniciarConsumo };
