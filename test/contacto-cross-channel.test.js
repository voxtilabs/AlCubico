'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const {createServer}=require('node:http');
const {randomUUID}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const {makeOmniRoutes}=require('../integrations/omni/routes.cjs');
const {createCallbackServer}=require('../integrations/callback/server.cjs');

// Full internal chain with real PostgreSQL and real HTTP hops: only Voxia is a double.
test('formulario web -> caso provisional -> llamada -> enlace, con PostgreSQL real',{skip:process.env.OMNI_E2E_PG!=='1',timeout:60000},async t=>{
  const name='waterx-contacto-'+randomUUID();
  function docker(args,input){return spawnSync('docker',['--host','unix:///var/run/docker.sock',...args],{input,encoding:'utf8',timeout:15000});}
  assert.equal(docker(['run','--pull=never','-d','--rm','--name',name,'--network','none','-e','POSTGRES_HOST_AUTH_METHOD=trust','postgres:16-alpine']).status,0);
  t.after(()=>docker(['rm','-f',name]));
  const query=async sql=>{const r=docker(['exec','-i',name,'psql','-X','-qAt','-U','postgres','-v','ON_ERROR_STOP=1'],sql);if(r.status!==0)throw Error('test database failed');return r.stdout;};
  for(let i=0;i<100;i++){if(docker(['exec',name,'pg_isready','-h','127.0.0.1','-U','postgres']).status===0)break;await delay(100);}
  for(const f of ['db/schema.sql','db/client-office.sql','integrations/sip/schema.sql','integrations/omni/schema.sql'])await query(readFileSync(resolve(__dirname,'..',f),'utf8'));
  // A real customer coexists with the provisional web account.
  await query(`INSERT INTO public.accounts VALUES ('WX-000001','Fixture Uno','Calle 1','m-1','residencial');
    INSERT INTO public.cases(case_id,account_id,subject,subject_key) VALUES ('C-202612-000001','WX-000001','Consulta','consulta');`);
  const webToken='n'.repeat(32);
  const env={ALCUBICO_OMNI_ENABLED:'1',OMNI_WHATSAPP_TOKEN:'w'.repeat(32),OMNI_VOXIA_TOKEN:'v'.repeat(32),OMNI_WEB_TOKEN:webToken,SIP_VOXIA_TENANT:'tenant',SIP_VOXIA_AGENT:'agent'};
  const route=makeOmniRoutes({env,query,readBody:req=>new Promise((resolveBody,reject)=>{let b='';req.on('data',c=>b+=c);req.on('end',()=>{try{resolveBody(JSON.parse(b))}catch{resolveBody(null)}});req.on('error',reject);}),
    send:(res,status,data)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(data));}});
  const omni=createServer(async(req,res)=>{const path=new URL(req.url,'http://x').pathname;if(!await route(req,res,path)){res.writeHead(404);res.end();}});
  omni.listen(0,'127.0.0.1');await delay(0);
  t.after(()=>omni.close());
  const requestId=randomUUID();
  const callId='11111111-2222-4333-8444-555555555555';
  let voxiaBody=null;
  let voxiaCalls=0;
  const app=createCallbackServer({origin:'https://al3.voxtilabs.cl',voxiaOrigin:'http://127.0.0.1:8093',agentId:'a'.repeat(32),token:'b'.repeat(32),
    omni:{url:`http://127.0.0.1:${omni.address().port}`,token:webToken},pollDelay:1,pollBudget:2000,
    async upstream(url,options){voxiaCalls++;if(voxiaCalls>1)return new Response('{"detail":"ya enviada"}',{status:409});voxiaBody=JSON.parse(options.body);return new Response(JSON.stringify({id:'c'.repeat(32),status:'scheduled'}),{status:202});},
    async statusFetch(){return new Response(JSON.stringify({status:'queued',call_id:callId}),{status:200});}});
  app.listen(0,'127.0.0.1');await delay(0);
  t.after(()=>app.close());
  const send=body=>fetch(`http://127.0.0.1:${app.address().port}/api/contacto/llamada`,{method:'POST',headers:{origin:'https://al3.voxtilabs.cl','content-type':'application/json'},body:JSON.stringify(body)});
  const response=await send({phone:'+56 9 1234 5678',topic:'lectura',authorized:true,requestId});
  assert.equal(response.status,202);
  assert.equal((await response.json()).status,'accepted');
  assert.equal(voxiaBody.lead_id.startsWith('C-900000-'),true);
  assert.equal(voxiaBody.metadata.account_id,'WX-900001');
  assert.equal(voxiaBody.metadata.source,'web');
  // the case, the single provisional account and the binding landed in PostgreSQL
  const binding=(await query(`SELECT json_build_object('case_id',b.case_id,'account_id',b.account_id,'source_tenant',b.source_tenant,'source_agent',b.source_agent,'source_call',b.source_call) FROM public.omni_voice_bindings b`)).trim();
  assert.deepEqual(JSON.parse(binding),{case_id:voxiaBody.lead_id,account_id:'WX-900001',source_tenant:'tenant',source_agent:'agent',source_call:callId});
  assert.equal(Number((await query(`SELECT count(*) FROM public.accounts WHERE account_id='WX-900001'`)).trim()),1);
  assert.equal(Number((await query(`SELECT count(*) FROM public.cases WHERE account_id='WX-900001'`)).trim()),1);
  assert.equal(Number((await query(`SELECT count(*) FROM public.cases WHERE account_id='WX-000001'`)).trim()),1); // untouched
  // a retry of the same request reuses the same case and does not duplicate anything
  const again=await send({phone:'+56 9 1234 5678',topic:'lectura',authorized:true,requestId});
  assert.equal((await again.json()).status,'pending'); // Voxia already took it (409 simulated by a fresh upstream)
  assert.equal(Number((await query(`SELECT count(*) FROM public.cases WHERE account_id='WX-900001'`)).trim()),1);
  // the wrong token never reaches the store
  const bad=await fetch(`http://127.0.0.1:${omni.address().port}/api/omni/web/case`,{method:'POST',headers:{authorization:'Bearer '+'w'.repeat(32),'content-type':'application/json'},body:JSON.stringify({requestId,topic:'lectura'})});
  assert.equal(bad.status,401);
});
