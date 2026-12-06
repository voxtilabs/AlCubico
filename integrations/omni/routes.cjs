'use strict';
const {timingSafeEqual, createHash}=require('node:crypto');
const digest=value=>createHash('sha256').update(value).digest();
function makeOmniRoutes({env,query,readBody,send,storeFactory}) {
  const enabled=env.ALCUBICO_OMNI_ENABLED==='1';
  const store=enabled ? (storeFactory||require('./store.cjs').crearStore)({query}):null;
  return async function route(req,res,path){
    const voice=path==='/api/omni/voxia/lookup';
    const incoming=path==='/api/omni/whatsapp/received';
    const outgoing=path==='/api/omni/whatsapp/accepted';
    const checkLink=path==='/api/omni/whatsapp/link-status';
    const photo=path==='/api/omni/whatsapp/latest-photo'||path==='/api/omni/whatsapp/bill';
    const callback=path==='/api/omni/whatsapp/callback';
    const bind=path==='/api/omni/whatsapp/callback/bind';
    const webCase=path==='/api/omni/web/case';
    const webBind=path==='/api/omni/web/bind';
    if(!voice&&!incoming&&!outgoing&&!checkLink&&!photo&&!callback&&!bind&&!webCase&&!webBind)return false;
    const answer=(s,b)=>{send(res,s,b);return true;};
    if(!enabled||req.method!=='POST')return answer(404,{error:'not_found'});
    const key=voice?env.OMNI_VOXIA_TOKEN:webCase||webBind?env.OMNI_WEB_TOKEN:env.OMNI_WHATSAPP_TOKEN;
    if(!key||key.length<32||env.OMNI_VOXIA_TOKEN===env.OMNI_WHATSAPP_TOKEN)return answer(503,{error:'not_configured'});
    if((webCase||webBind)&&(key===env.OMNI_VOXIA_TOKEN||key===env.OMNI_WHATSAPP_TOKEN))return answer(503,{error:'not_configured'});
    const auth=req.headers.authorization||'';
    if(!timingSafeEqual(digest(auth),digest('Bearer '+key)))return answer(401,{error:'unauthorized'});
    try {
      const b=await readBody(req);if(!b||typeof b!=='object'||Array.isArray(b))return answer(400,{error:'invalid_body'});
      if(voice){
        if(b.operation!=='lookup'||!env.SIP_VOXIA_AGENT||!env.SIP_VOXIA_TENANT||b.tenant_id!==env.SIP_VOXIA_TENANT||typeof b.call_id!=='string'||!b.call_id||b.call_id.length>200||b.call_id!==req.headers['x-voxia-call-id'])return answer(403,{error:'invalid_scope'});
        const found=await store.voiceContext({tenant:env.SIP_VOXIA_TENANT,agent:env.SIP_VOXIA_AGENT,callId:b.call_id});
        if(!found)return answer(200,{estado:'llamada_no_vinculada'});
        // Voxia caps the lookup result at 4500 characters. Preserve whole turns.
        const history=[];let bytes=0;
        for(const row of found.history.filter(x=>x.channel==='whatsapp').slice(-12).reverse()){
          const turn={actor:row.actor,text:String(row.text).slice(0,500)};bytes+=Buffer.byteLength(JSON.stringify(turn));if(bytes>3600)break;history.unshift(turn);
        }
        return answer(200,{estado:'vinculada',caseId:found.caseId,historial_whatsapp:history});
      }
      if(photo){
        if(!env.OMNI_ZERNIO_ACCOUNT||b.sourceAccount!==env.OMNI_ZERNIO_ACCOUNT||env.ALCUBICO_WHATSAPP_FACTS!=='1')return answer(403,{error:'invalid_scope'});
        const data=path.endsWith('/bill')?await store.customerBill(b):await store.latestMeterPhoto(b);return data?answer(200,data):answer(404,{error:'not_linked'});
      }
      if(checkLink){
        if(!env.OMNI_ZERNIO_ACCOUNT||b.sourceAccount!==env.OMNI_ZERNIO_ACCOUNT)return answer(403,{error:'invalid_scope'});
        return answer(200,{linked:await store.isLinked({sourceAccount:b.sourceAccount,sourceChat:b.sourceChat})});
      }
      if(webCase){
        // One fresh case per web request, in the single provisional account.
        if(typeof b.requestId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(b.requestId)||typeof b.topic!=='string'||!/^[a-z]{1,24}$/u.test(b.topic))return answer(400,{error:'invalid_request'});
        const data=await store.webCase({requestId:b.requestId,topic:b.topic});
        return data?answer(200,data):answer(503,{error:'omni_unavailable'});
      }
      if(webBind){
        if(typeof b.caseId!=='string'||!/^C-900000-[0-9]{6}$/u.test(b.caseId)||typeof b.callId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(b.callId))return answer(400,{error:'invalid_request'});
        if(!env.SIP_VOXIA_TENANT||!env.SIP_VOXIA_AGENT)return answer(503,{error:'not_configured'});
        const data=await store.webBind({caseId:b.caseId,callId:b.callId,tenant:env.SIP_VOXIA_TENANT,agent:env.SIP_VOXIA_AGENT});
        if(!data||data.case!==true)return answer(404,{error:'not_found'});
        if(data.bound)return answer(200,{bound:true,caseId:b.caseId});
        return answer(409,{error:'call_already_bound'});
      }
      if(callback){
        // Read-only: resolves the link through the already stored message.
        if(!env.OMNI_ZERNIO_ACCOUNT||b.sourceAccount!==env.OMNI_ZERNIO_ACCOUNT||env.ALCUBICO_WHATSAPP_FACTS!=='1')return answer(403,{error:'invalid_scope'});
        if(typeof b.sourceChat!=='string'||!b.sourceChat||b.sourceChat.length>512||typeof b.sourceMessage!=='string'||!b.sourceMessage||b.sourceMessage.length>512||typeof b.text!=='string'||!b.text.trim()||b.text.length>16000||typeof b.at!=='string'||!Number.isFinite(Date.parse(b.at)))return answer(400,{error:'invalid_event'});
        const data=await store.callbackContext({sourceAccount:b.sourceAccount,sourceChat:b.sourceChat,sourceMessage:b.sourceMessage});
        return answer(200,data||{linked:false});
      }
      if(bind){
        if(!env.OMNI_ZERNIO_ACCOUNT||b.sourceAccount!==env.OMNI_ZERNIO_ACCOUNT||env.ALCUBICO_WHATSAPP_FACTS!=='1')return answer(403,{error:'invalid_scope'});
        if(typeof b.sourceChat!=='string'||!b.sourceChat||b.sourceChat.length>512||typeof b.sourceMessage!=='string'||!b.sourceMessage||b.sourceMessage.length>512||typeof b.callId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(b.callId))return answer(400,{error:'invalid_call'});
        if(!env.SIP_VOXIA_TENANT||!env.SIP_VOXIA_AGENT)return answer(503,{error:'not_configured'});
        const data=await store.bindVoiceCall({sourceAccount:b.sourceAccount,sourceChat:b.sourceChat,sourceMessage:b.sourceMessage,tenant:env.SIP_VOXIA_TENANT,agent:env.SIP_VOXIA_AGENT,callId:b.callId});
        if(!data)return answer(404,{error:'not_linked'});
        if(data.bound)return answer(200,{bound:true,caseId:data.caseId});
        return answer(409,{error:'call_already_bound'});
      }
      if(!env.OMNI_ZERNIO_ACCOUNT||b.sourceAccount!==env.OMNI_ZERNIO_ACCOUNT||typeof b.sourceChat!=='string'||!b.sourceChat||b.sourceChat.length>512||typeof b.sourceMessage!=='string'||!b.sourceMessage||b.sourceMessage.length>512||typeof b.text!=='string'||!b.text.trim()||b.text.length>16000||typeof b.at!=='string'||!Number.isFinite(Date.parse(b.at)))return answer(400,{error:'invalid_event'});
      const entry={sourceAccount:b.sourceAccount,sourceChat:b.sourceChat,sourceMessage:b.sourceMessage,at:b.at,text:b.text};
      if(incoming){
        const result=await store.inbound(entry);if(!result)return answer(200,{linked:false});
        if(env.ALCUBICO_WHATSAPP_FACTS==='1'){
          const facts=await store.customerFacts(entry);if(!facts)return answer(200,{linked:false});
          return answer(200,{linked:true,history:result.history,facts});
        }
        return answer(200,{linked:true,history:result.history});
      }
      await store.outbound(entry);return answer(200,{ok:true});
    }catch{return answer(503,{error:'omni_unavailable'});}
  };
}
module.exports={makeOmniRoutes};
