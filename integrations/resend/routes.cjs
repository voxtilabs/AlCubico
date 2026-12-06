'use strict';
const {createHash,createHmac,timingSafeEqual}=require('node:crypto');
const uuid=/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const events=new Map(Object.entries({'email.sent':'sent','email.delivery_delayed':'delayed','email.delivered':'delivered','email.opened':'opened','email.bounced':'bounced','email.failed':'failed','email.suppressed':'suppressed','email.complained':'complained'}));
const hash=s=>createHash('sha256').update(s).digest();
const bytesSql=s=>`convert_from(decode('${Buffer.from(s).toString('base64')}','base64'),'UTF8')`;
const dateOk=s=>typeof s==='string' && /^\d{4}-\d\d-\d\dT/.test(s)&&Number.isFinite(Date.parse(s));
function verified(raw,h,secret,now=Date.now()){
  const id=h['svix-id'],ts=h['svix-timestamp'],sig=h['svix-signature'];
  if(typeof id!=='string'||!/^msg_[A-Za-z0-9_-]{1,128}$/.test(id)||typeof ts!=='string'||!/^\d{10,11}$/.test(ts)||Math.abs(now/1000-Number(ts))>300||typeof sig!=='string'||!/^whsec_[A-Za-z\d+/]+={0,2}$/.test(secret||''))return false;
  const key=Buffer.from(secret.slice(6),'base64');if(key.length<16)return false;
  const expected=createHmac('sha256',key).update(`${id}.${ts}.`).update(raw).digest('base64');
  return sig.split(' ').some(s=>{const v=s.startsWith('v1,')?s.slice(3):'';return /^[A-Za-z0-9+/]{43}=$/.test(v)&&timingSafeEqual(Buffer.from(v),Buffer.from(expected));});
}
async function rawBody(req){let n=0;const parts=[];for await(const p of req){n+=p.length;if(n>131072)throw Object.assign(Error(),{status:413});parts.push(p);}return Buffer.concat(parts);}
function makeResendRoutes({env,query,send,readBody}){
 const enabled=env.ALCUBICO_RESEND_TRACKING==='1';
 return async (req,res,path,principal)=>{
  const list=/^\/api\/cases\/(C-\d{6}-\d{6})\/email-deliveries$/.exec(path);
  const hook=path==='/api/email/resend/webhook',accepted=path==='/api/email/accepted';
  if(!list&&!hook&&!accepted)return false;
  const answer=(n,data)=>{send(res,n,data);return true;};
  try {
   if(list){if(!principal||principal.role!=='admin')return answer(principal?403:401,{error:'forbidden'});if(req.method!=='GET')return answer(405,{error:'method'});if(!enabled)return answer(200,{enabled:false,deliveries:[]});
    const sql=`SELECT coalesce(json_agg(x ORDER BY x."acceptedAt" DESC),'[]')::text FROM (SELECT d.email_id AS id,d.kind,d.reference,d.accepted_at AS "acceptedAt",coalesce(e.status,'accepted') AS status,coalesce(e.occurred_at,d.accepted_at) AS "occurredAt" FROM public.email_deliveries d JOIN public.cases c ON (c.case_id,c.account_id)=(d.case_id,d.account_id) LEFT JOIN LATERAL (SELECT status,occurred_at FROM public.email_delivery_receipts r WHERE r.email_id=d.email_id ORDER BY CASE status WHEN 'complained' THEN 5 WHEN 'bounced' THEN 4 WHEN 'suppressed' THEN 4 WHEN 'failed' THEN 4 WHEN 'opened' THEN 3 WHEN 'delivered' THEN 2 ELSE 1 END DESC, occurred_at DESC,event_id LIMIT 1) e ON true WHERE c.case_id='${list[1]}' ORDER BY d.accepted_at DESC,d.email_id LIMIT 60) x`;
    return answer(200,{enabled:true,deliveries:JSON.parse(await query(sql))});}
   if(!enabled||req.method!=='POST')return answer(404,{error:'not_found'});
   if(hook){const secret=env.RESEND_WEBHOOK_SECRET;if(!secret)return answer(503,{error:'not_configured'});const raw=await rawBody(req);if(!verified(raw,req.headers,secret))return answer(401,{error:'invalid_signature'});
    let e;try{e=JSON.parse(raw.toString('utf8'));}catch{return answer(400,{error:'invalid_event'});}if(!events.has(e?.type))return answer(200,{ignored:true});
    if(typeof e.data?.email_id!=='string'||!uuid.test(e.data.email_id)||!dateOk(e.created_at))return answer(400,{error:'invalid_event'});
    await query(`INSERT INTO public.email_delivery_receipts(event_id,email_id,status,occurred_at) VALUES (${bytesSql(req.headers['svix-id'])},'${e.data.email_id}','${events.get(e.type)}','${new Date(e.created_at).toISOString()}') ON CONFLICT (event_id) DO NOTHING`);return answer(200,{ok:true});}
   const token=env.RESEND_TRACKING_INGEST_TOKEN;if(!token||token.length<32)return answer(503,{error:'not_configured'});
   if(!timingSafeEqual(hash(req.headers.authorization||''),hash('Bearer '+token)))return answer(401,{error:'unauthorized'});
   const b=await readBody(req);if(!b||typeof b.emailId!=='string'||!uuid.test(b.emailId)||typeof b.caseId!=='string'||!/^C-\d{6}-\d{6}$/.test(b.caseId)||typeof b.accountId!=='string'||!/^WX-\d{6}$/.test(b.accountId)||!['bill','request'].includes(b.kind)||!dateOk(b.acceptedAt)||(b.reference!=null&&(typeof b.reference!=='string'||b.reference.length>80||/[\x00-\x1f]/.test(b.reference))))return answer(400,{error:'invalid_delivery'});
   const out=await query(`INSERT INTO public.email_deliveries AS d(email_id,case_id,account_id,kind,reference,accepted_at) SELECT '${b.emailId}',c.case_id,c.account_id,'${b.kind}',${b.reference==null?'NULL':bytesSql(b.reference)},'${new Date(b.acceptedAt).toISOString()}' FROM public.cases c WHERE (case_id,account_id)=('${b.caseId}','${b.accountId}') ON CONFLICT(email_id) DO UPDATE SET email_id=d.email_id WHERE (d.case_id,d.account_id,d.kind,d.reference,d.accepted_at) IS NOT DISTINCT FROM (excluded.case_id,excluded.account_id,excluded.kind,excluded.reference,excluded.accepted_at) RETURNING 'ok'`);
   return out.trim().split('\n').includes('ok')?answer(200,{ok:true}):answer(409,{error:'case_or_delivery_conflict'});
  }catch(e){return answer(e.status||e.statusCode||503,{error:'email_tracking_unavailable'});}
 };
}
module.exports={makeResendRoutes,verified};
