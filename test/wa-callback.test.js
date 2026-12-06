'use strict';
const test=require('node:test'),assert=require('node:assert/strict');const {spawnSync}=require('node:child_process');
const {makeOmniRoutes}=require('../integrations/omni/routes.cjs');
const {crearStore}=require('../integrations/omni/store.cjs');

const UUID='11111111-2222-4333-8444-555555555555';
const CONTEXT={linked:true,caseId:'C-202612-000001',accountId:'WX-000001',name:'Fixture',
  history:[{canal:'whatsapp',actor:'customer',texto:'necesito ayuda con la boleta'},{canal:'whatsapp',actor:'agent',texto:'te adjunto el informe'}],
  facts:{caso:{folio:'C-202612-000001',estado:'open',cargo_bloqueado:false},documentos_ultimos_6:[{folio:'D-1',periodo:'2026-11',total_clp:26226,pago:'unpaid'}],lecturas_ultimas_3:[]}};

function program({voxia=true,context=CONTEXT,received={linked:true},voxiaPost=null,body}){
 return `import os,tempfile,runpy,time,json,hmac,hashlib,datetime as dt,urllib.error
os.environ.update(WHATSAPP_ZERNIO_ACCOUNT_ID='acct',INGRESS_HMAC_SECRET='s'*32,INGRESS_SINCE='0',WHATSAPP_ZERNIO_API_KEY='zkey',OMNI_WHATSAPP_TOKEN='otoken',INGRESS_AUTO_ACK='1')
${voxia?"os.environ.update(VOXIA_CALLBACK_ENABLED='1',VOXIA_API_URL='http://voxia.test',VOXIA_AGENT_ID='agent-1',VOXIA_API_KEY='vkey')":'pass'}
with tempfile.TemporaryDirectory() as tmp:
 os.environ['INGRESS_DB']=tmp+'/db'
 rx=runpy.run_path('integrations/zernio-ingress/receiver.py');rx['prepare']()
 g=rx['tick'].__globals__
 CONTEXT=json.loads(${JSON.stringify(JSON.stringify(context))})
 RECEIVED=json.loads(${JSON.stringify(JSON.stringify(received))})
 STATE={'status':'queued','call_id':'${UUID}'}
 messages=[];voxia=[];binds=[]
 def post(url,obj,h):
  if url.endswith('/callback/bind'):binds.append(obj);return {'bound':True,'caseId':CONTEXT.get('caseId')}
  if url.endswith('/callback'):return CONTEXT
  if url.endswith('/received'):return RECEIVED
  if url.endswith('/accepted'):return {'ok':True}
  if url.startswith('http://voxia.test/'):
   ${voxiaPost||"voxia.append((obj,h));return {'id':'req-1','status':'scheduled','call_id':''}"}
  messages.append(obj['message']);return {'success':True,'data':{'messageId':'out'+str(len(messages))}}
 def get_json(url,h):return dict(STATE)
 rx['CB']['get_json']=get_json;g['post']=post
 at=dt.datetime.now(dt.timezone.utc).isoformat()
 def send(mid,text,phone='+56912345678'):
  obj={'id':'e'+mid,'event':'message.received','timestamp':at,'account':{'id':'acct'},'message':{'platform':'whatsapp','platformMessageId':mid,'direction':'incoming','text':text,'sender':{'id':phone[1:],'phoneNumber':phone},'sentAt':at,'conversationId':'c1'},'conversation':{'id':'c1','participantId':phone[1:]}}
  raw=json.dumps(obj).encode();assert rx['accept'](raw,{'X-Zernio-Signature':hmac.new(b's'*32,raw,'sha256').hexdigest()})==204
  return 'e'+mid
 def rows():
  with rx['db']() as c:return [dict(r) for r in c.execute('SELECT event,status,request,call,detail FROM callback_requests ORDER BY created')]
 def inbox(event):
  with rx['db']() as c:return c.execute('SELECT reply,mirror FROM inbox WHERE event=?',(event,)).fetchone()
 def age():
  with rx['db']() as c:c.execute('UPDATE inbox SET created=created-8')
 ${body}
`;
}

function runPy(src){const r=spawnSync('python3',['-I','-c',src],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);}

test('intención: pedidos cortos de llamada sí; negaciones, consultas y charla no',()=>{
 runPy(String.raw`import runpy
f=runpy.run_path('integrations/zernio-ingress/callback.py');i=f['intent']
for t in ['me puedes llamar?','llámame','llámenme','quiero que me llamen','me pueden llamar','necesito una llamada','llámame ahora','me pueden llamar mañana?','hola, me podrías llamar por favor','podrían llamarme']:
 assert i(t)=='call',(t,i(t))
for t in ['no me llamen','no quiero llamadas','¿puedo llamarlos?','cuál es su número','me llamaron?','cuánto debo','hola','mándame la boleta y llámenme','mándame la foto del medidor','por favor no me llamen','gracias por la llamada de ayer']:
 assert i(t) is None,(t,i(t))
assert i('llámame '+'por favor '*80) is None`);
});

test('sin variables de Voxia el mensaje sigue el curso normal hacia la IA',()=>{
 runPy(program({voxia:false,body:`
 eid=send('m1','me puedes llamar?')
 assert inbox(eid)[0]=='pending'
 age()
 rx['tick']()
 assert len(rows())==0
 assert len(messages)==1 and 'Recibí tu mensaje' in messages[0]
 assert not voxia and not binds`}));
});

test('chat sin vínculo: pide el número de cliente y no pide ninguna llamada',()=>{
 runPy(program({context:{linked:false},received:{linked:false},body:`
 eid=send('m1','me puedes llamar?')
 age()
 rx['tick']()
 assert inbox(eid)[1]=='unlinked'
 rx['callback_tick']()
 assert [r['status'] for r in rows()]==['unlinked']
 assert len(messages)==1 and 'número de cliente' in messages[0]
 assert inbox(eid)[0]=='identification_accepted'
 assert not voxia and not binds`}));
});

test('llamada pedida a Voxia, enlazada con el call_id real, sin duplicar y con seguimiento',()=>{
 runPy(program({body:`
 e1=send('m1','me puedes llamar?')
 age()
 rx['tick']();rx['callback_tick']()
 assert len(voxia)==1
 obj,h=voxia[0]
 assert set(obj)=={'phone_number','name','lead_context','contact_authorized','lead_id','metadata'}
 assert obj['phone_number']=='+56912345678' and obj['contact_authorized'] is True and obj['lead_id']=='C-202612-000001'
 assert obj['metadata']=={'case_id':'C-202612-000001','account_id':'WX-000001','source':'whatsapp'}
 assert obj['name']=='Cliente de AlCubico'
 assert 'pidio por WhatsApp' in obj['lead_context'] and 'WX-000001' in obj['lead_context'] and 'Pedido del cliente: me puedes llamar?' in obj['lead_context'] and 'boleta D-1' in obj['lead_context']
 assert h['Idempotency-Key']==hashlib.sha256(('alcubico-callback:'+e1).encode()).hexdigest()
 assert len(binds)==1 and binds[0]['callId']=='${UUID}' and binds[0]['callId']!='req-1'
 assert len(messages)==1 and messages[0]=='Te llamamos ahora desde AlCubico al número terminado en 5678.'
 assert inbox(e1)[0]=='callback_placed'
 r=rows()[0];assert r['status']=='placed' and r['request']=='req-1' and r['call']=='${UUID}'
 e2=send('m2','llámame')
 with rx['db']() as c:c.execute('UPDATE inbox SET created=created-8 WHERE event=?',(e2,))
 rx['tick']();rx['tick']()
 STATE['status']='active'
 rx['callback_tick']()
 assert len(voxia)==1
 assert [r['status'] for r in rows()]==['placed','duplicate']
 assert messages[1]=='Ya te estamos llamando'
 assert inbox(e2)[0]=='callback_queued'
 STATE['status']='completed'
 g['FOLLOW_AT'].clear()
 rx['callback_tick']()
 assert [r['status'] for r in rows()]==['done','duplicate']
 assert rows()[0]['detail']=='completed' and inbox(e1)[0]=='callback_done'
 assert len(messages)==2`}));
});

test('Voxia rechaza la credencial: mensaje honesto, nunca "te llamamos"',()=>{
 runPy(program({voxiaPost:"voxia.append((obj,h));raise urllib.error.HTTPError(url,401,'Unauthorized',None,None)",body:`
 eid=send('m1','me puedes llamar?')
 age()
 rx['tick']();rx['callback_tick']()
 assert len(voxia)==1 and len(messages)==1
 assert messages[0].startswith('No pude llamarte ahora.')
 assert 'Te llamamos' not in messages[0]
 assert inbox(eid)[0]=='callback_failed'
 r=rows()[0];assert r['status']=='failed' and r['detail']=='http_401' and not binds`}));
});

test('al arrancar, una solicitud en sending pasa a uncertain sin volver a llamar a Voxia',()=>{
 runPy(program({body:`
 with rx['db']() as c:
  c.execute("INSERT INTO inbox(event,mid,chat,direction,at,body,direct,created,mirror,reply) VALUES ('e1','m1','c1','incoming',?,'me puedes llamar?',1,?,'linked','callback_queued')",(at,time.time()-8))
  c.execute("INSERT INTO callback_requests(event,chat,phone,created,status) VALUES ('e1','c1','+56912345678',?,'sending')",(time.time()-8,))
 rx['prepare']()
 assert [r['status'] for r in rows()]==['uncertain']
 rx['callback_tick']()
 assert [r['status'] for r in rows()]==['uncertain']
 assert not voxia and not messages and not binds`}));
});

test('una respuesta de Operaciones posterior anula la llamada',()=>{
 runPy(program({body:`
 eid=send('m1','me puedes llamar?')
 age()
 rx['tick']()
 with rx['db']() as c:c.execute("INSERT INTO operator_outbox VALUES ('op1','c1','Te llamamos desde la oficina',?,'accepted')",(time.time(),))
 rx['callback_tick']()
 assert [r['status'] for r in rows()]==['operator']
 assert not voxia and not messages and not binds
 assert inbox(eid)[0]=='callback_queued'`}));
});

test('rutas omni de callback y bind: alcance, validación y 409 sin reasignar',async()=>{
 const env={ALCUBICO_OMNI_ENABLED:'1',OMNI_VOXIA_TOKEN:'V'.repeat(32),OMNI_WHATSAPP_TOKEN:'W'.repeat(32),OMNI_ZERNIO_ACCOUNT:'test-account',SIP_VOXIA_TENANT:'tenant',SIP_VOXIA_AGENT:'agent',ALCUBICO_WHATSAPP_FACTS:'1'};
 const data={linked:true,caseId:'C-202612-000001',accountId:'WX-000001',name:'Fixture',history:[{canal:'whatsapp',actor:'customer',texto:'hola'}],facts:{caso:{folio:'C-202612-000001'}}};
 const calls=[];let ctx=null,bindResult=null;
 const store=()=>({callbackContext:async e=>{calls.push(['ctx',e]);return ctx;},bindVoiceCall:async e=>{calls.push(['bind',e]);return bindResult;}});
 const build=(e)=>makeOmniRoutes({env:e,readBody:r=>r.body,send:(res,status,body)=>Object.assign(res,{status,data:body}),storeFactory:store});
 const route=build(env);
 const call=async(r,path,token,body)=>{const res={};await r({method:'POST',headers:{authorization:'Bearer '+token},body},res,path);return res;};
 const e={sourceAccount:'test-account',sourceChat:'chat1',sourceMessage:'m1',at:'2026-12-06T12:00:00Z',text:'me puedes llamar?'};
 const b={...e,callId:UUID};
 assert.equal((await call(route,'/api/omni/whatsapp/callback',env.OMNI_VOXIA_TOKEN,e)).status,401);
 assert.equal((await call(route,'/api/omni/whatsapp/callback',env.OMNI_WHATSAPP_TOKEN,{...e,sourceAccount:'other'})).status,403);
 assert.equal((await call(route,'/api/omni/whatsapp/callback',env.OMNI_WHATSAPP_TOKEN,{...e,text:' '})).status,400);
 ctx=null;assert.deepEqual((await call(route,'/api/omni/whatsapp/callback',env.OMNI_WHATSAPP_TOKEN,e)).data,{linked:false});
 ctx=data;assert.deepEqual((await call(route,'/api/omni/whatsapp/callback',env.OMNI_WHATSAPP_TOKEN,e)).data,data);
 assert.deepEqual(calls.at(-1),['ctx',{sourceAccount:'test-account',sourceChat:'chat1',sourceMessage:'m1'}]);
 assert.equal((await call(route,'/api/omni/whatsapp/callback/bind',env.OMNI_WHATSAPP_TOKEN,{...b,callId:'req-1'})).status,400);
 bindResult=null;assert.equal((await call(route,'/api/omni/whatsapp/callback/bind',env.OMNI_WHATSAPP_TOKEN,b)).status,404);
 bindResult={bound:false,caseId:'C-202612-000002'};const conflict=await call(route,'/api/omni/whatsapp/callback/bind',env.OMNI_WHATSAPP_TOKEN,{...b,caseId:'C-202612-000002'});
 assert.equal(conflict.status,409);assert.deepEqual(conflict.data,{error:'call_already_bound'});
 bindResult={bound:true,caseId:'C-202612-000001'};const ok=await call(route,'/api/omni/whatsapp/callback/bind',env.OMNI_WHATSAPP_TOKEN,{...b,caseId:'otro'});
 assert.equal(ok.status,200);assert.deepEqual(ok.data,{bound:true,caseId:'C-202612-000001'});
 assert.deepEqual(calls.at(-1),['bind',{sourceAccount:'test-account',sourceChat:'chat1',sourceMessage:'m1',tenant:'tenant',agent:'agent',callId:UUID}]);
 const resOff={};await build({...env,ALCUBICO_WHATSAPP_FACTS:'0'})({method:'POST',headers:{authorization:'Bearer '+env.OMNI_WHATSAPP_TOKEN},body:e},resOff,'/api/omni/whatsapp/callback');
 assert.equal(resOff.status,403);
 const resSip={};await build({...env,SIP_VOXIA_TENANT:'',SIP_VOXIA_AGENT:''})({method:'POST',headers:{authorization:'Bearer '+env.OMNI_WHATSAPP_TOKEN},body:b},resSip,'/api/omni/whatsapp/callback/bind');
 assert.equal(resSip.status,503);
});

test('store: entradas inválidas no llegan a SQL y el bind nunca reasigna',async()=>{
 const seen=[];const store=crearStore({query:async s=>{seen.push(s);throw new Error('boom');}});
 await assert.rejects(store.callbackContext({sourceAccount:'a',sourceChat:'c',sourceMessage:'m'}));
 assert.equal(seen.length,1);assert.match(seen[0],/omni_wa_messages/);
 assert.equal(await store.callbackContext({sourceAccount:'a',sourceChat:'',sourceMessage:'m'}),null);
 assert.equal(await store.bindVoiceCall({sourceAccount:'a',sourceChat:'c',sourceMessage:'m',tenant:'t',agent:'g'}),null);
 assert.equal(seen.length,1);
 await assert.rejects(store.bindVoiceCall({sourceAccount:'a',sourceChat:'c',sourceMessage:'m',tenant:'t',agent:'g',callId:UUID}));
 assert.equal(seen.length,2);assert.match(seen[1],/ON CONFLICT \(source_tenant, source_call\) DO NOTHING/);
});
