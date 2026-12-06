'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const {createHmac,randomBytes}=require('node:crypto');
const {verified,makeResendRoutes}=require('../integrations/resend/routes.cjs');const {makeGestion}=require('../admin-gestion.mts');
test('Resend: firma Svix incluye ID, timestamp y cuerpo crudo; rechaza alteración y replay antiguo',()=>{
 const raw=Buffer.from('{"type":"email.delivered"}'),now=Date.now(),key=randomBytes(32),secret='whsec_'+key.toString('base64');const h={'svix-id':'msg_fixture','svix-timestamp':String(Math.floor(now/1000))};h['svix-signature']='v1,'+createHmac('sha256',key).update(`${h['svix-id']}.${h['svix-timestamp']}.`).update(raw).digest('base64');assert.equal(verified(raw,h,secret,now),true);assert.equal(verified(Buffer.from('{}'),h,secret,now),false);assert.equal(verified(raw,h,secret,now+305000),false);
});
test('Cobranza, lecturas y seguimiento por correo no exponen datos a clientes; periodo inválido no consulta SQL',async()=>{
 let hits=0;const query=async()=>{hits++;return '[]';};const res={};const send=(r,status,body)=>Object.assign(r,{status,body});const gestion=makeGestion(query,send);for(const area of ['lecturas','cobranza']){await gestion({method:'GET',url:'/?period=2026-11'},res,area,'client');assert.equal(res.status,403);await gestion({method:'GET',url:'/?period=2026-99'},res,area,'admin');assert.equal(res.status,400);}assert.equal(hits,0);const email=makeResendRoutes({env:{ALCUBICO_RESEND_TRACKING:'1'},send,query});await email({method:'GET'},res,'/api/cases/C-202611-854859/email-deliveries',{role:'client'});assert.equal(res.status,403);assert.equal(hits,0);
});
