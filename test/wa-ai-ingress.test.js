'use strict';
const test=require('node:test'),assert=require('node:assert/strict');const {spawnSync}=require('node:child_process');
test('webhook: respuesta de IA usa solo la cuenta vinculada, se envía una vez y queda en Atención',()=>{
 const py=String.raw`import os,tempfile,pathlib,runpy,time,json,hmac,hashlib,datetime as dt
with tempfile.TemporaryDirectory() as tmp:
 root=pathlib.Path(tmp);key=root/'key';key.write_text('sk-'+'x'*40);key.chmod(0o600)
 os.environ.update(WHATSAPP_ZERNIO_ACCOUNT_ID='account',INGRESS_HMAC_SECRET='s'*32,INGRESS_DB=str(root/'inbox'),INGRESS_SINCE='0',INGRESS_AUTO_ACK='1',INGRESS_OPENAI_KEY_FILE=str(key),OMNI_WHATSAPP_TOKEN='local',WHATSAPP_ZERNIO_API_KEY='fixture')
 rx=runpy.run_path('integrations/zernio-ingress/receiver.py');rx['prepare']();now=time.time();at=dt.datetime.fromtimestamp(now-8,dt.timezone.utc).isoformat();out=[];models=[]
 def inject(key,p):
  assert p['model']=='gpt-5.4-mini' and p['store'] is False
  models.append(json.loads(p['messages'][1]['content']));return {'choices':[{'finish_reason':'stop','message':{'content':'**Son $26.226.**'}}]}
 ai=rx['AI'];generate=ai['generate'];ai['generate']=lambda k,t,c:generate(k,t,c,post=inject)
 def post(url,obj,h):
  if url.endswith('/received'):return {'linked':True,'facts':{'caso':{'folio':'C-test'},'documentos_ultimos_6':[{'total_clp':26226,'pago':'unpaid','sensitive':'NO'}]},'history':[]}
  if url.endswith('/accepted'):return {'ok':True}
  out.append(obj['message']);return {'success':True,'data':{'messageId':'reply1'}}
 rx['tick'].__globals__['post']=post
 for i,txt in enumerate(['hola','cuánto debo']):
  obj={'id':'e'+str(i),'event':'message.received','timestamp':at,'account':{'id':'account'},'message':{'platform':'whatsapp','platformMessageId':'m'+str(i),'direction':'incoming','text':txt,'sender':{'id':'12025550123','phoneNumber':'+12025550123'},'sentAt':at,'conversationId':'c'},'conversation':{'id':'c','participantId':'12025550123'}};raw=json.dumps(obj).encode();headers={'X-Zernio-Signature':hmac.new(b's'*32,raw,'sha256').hexdigest()};assert rx['accept'](raw,headers)==204;assert rx['accept'](raw,headers)==204
 with rx['db']() as db:db.execute('update inbox set created=created-8')
 rx['tick']();rx['tick']();assert len(out)==1 and '*' not in out[0] and '26.226' in out[0];assert len(models)==1 and 'cuánto debo' in models[0]['consulta'] and 'NO' not in str(models[0]);
 with rx['db']() as db:assert db.execute("select count(*) from inbox where direction='outgoing'").fetchone()[0]==1;assert db.execute("select count(*) from inbox where reply='ai_accepted'").fetchone()[0]==1
 generate('fixture',['hola'],{'linked':False,'facts':{'caso':{'folio':'other'}},'history':[{'channel':'sip','text':'otro chat'}]},post=inject);assert models[-1]['datos_verificados']=={} and not models[-1]['historial_del_caso']
 # A provider rejection must not masquerade as an AI answer or lose the incoming event.
 ai['generate']=lambda *args:(_ for _ in ()).throw(RuntimeError('provider rejected'))
 bad=dict(obj,id='e-fail',message={**obj['message'],'platformMessageId':'m-fail','sentAt':dt.datetime.now(dt.timezone.utc).isoformat()});raw=json.dumps(bad).encode();assert rx['accept'](raw,{'X-Zernio-Signature':hmac.new(b's'*32,raw,'sha256').hexdigest()})==204
 with rx['db']() as db:db.execute("UPDATE inbox SET created=created-8 WHERE event='e-fail'")
 rx['tick']();assert len(out)==2 and 'no puedo consultar' in out[-1]
 with rx['db']() as db:assert db.execute("SELECT reply FROM inbox WHERE event='e-fail'").fetchone()[0]=='fallback_accepted'
 key.chmod(0o644)
 try:ai['credential']();raise AssertionError('accepted insecure file')
 except ValueError:pass`;
 const r=spawnSync('python3',['-I','-c',py],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);
});
