'use strict';
function createOmniClient(env,fetchImpl=fetch) {
  if(env.WHATSAPP_OMNI_ENABLED!=='1')return null;
  const base=new URL(env.WHATSAPP_OMNI_BASE_URL);
  if(base.username||base.password||base.hash||base.search||!(base.protocol==='https:'||(base.protocol==='http:'&&['localhost','127.0.0.1'].includes(base.hostname))))throw Error('omni_base');
  const token=env.OMNI_WHATSAPP_TOKEN;
  if(!token||token.length<32)throw Error('omni_token');
  const call=async(name,body)=>{
    const r=await fetchImpl(base.href.replace(/\/$/,'')+'/api/omni/whatsapp/'+name,{method:'POST',redirect:'error',signal:AbortSignal.timeout(4500),headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(body)});
    if(!r.ok)throw Error('omni_unavailable');return r.json();
  };
  return {inbound:e=>call('received',e),outbound:e=>call('accepted',e)};
}
module.exports={createOmniClient};
