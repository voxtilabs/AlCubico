'use strict';
const test=require('node:test'), assert=require('node:assert/strict'), {spawnSync}=require('node:child_process');
test('una nota pendiente no genera respuesta; el resultado local queda en el mismo evento sin guardar la URL',()=>{
 const script=String.raw`import tempfile,os,runpy,json,hmac,hashlib,datetime as dt
with tempfile.TemporaryDirectory() as tmp:
 os.environ.update(WHATSAPP_ZERNIO_ACCOUNT_ID='acct',INGRESS_HMAC_SECRET='s'*32,INGRESS_DB=tmp+'/inbox',INGRESS_AUTO_ACK='1',INGRESS_SINCE='0',WHATSAPP_ZERNIO_API_KEY='fixture');x=runpy.run_path('integrations/zernio-ingress/receiver.py');x['prepare']();audio=x['AUDIO'];assert audio['media_id']('https://otro.invalid/api/v1/whatsapp/media/123') is None;audio['download']=lambda *args:b'OggSfixture';audio['transcribe']=lambda *args:'mi lectura es siete';at=dt.datetime.now(dt.timezone.utc).isoformat();d={'id':'event','event':'message.received','account':{'id':'acct'},'message':{'platform':'whatsapp','conversationId':'chat','platformMessageId':'mid','direction':'incoming','sender':{'id':'12025550123','phoneNumber':'+12025550123'},'sentAt':at,'attachments':[{'type':'audio','url':'https://zernio.com/api/v1/whatsapp/media/123'}]},'conversation':{'id':'chat','participantId':'12025550123'}};raw=json.dumps(d).encode();h={'X-Zernio-Signature':hmac.new(b's'*32,raw,'sha256').hexdigest()};assert x['accept'](raw,h)==204
 with x['db']() as c:c.execute('UPDATE inbox SET created=created-6')
 x['tick']()
 with x['db']() as c:assert c.execute('SELECT reply,mirror FROM inbox').fetchone()[:]==('pending','audio_wait')
 assert x['transcribe_one']();assert x['accept'](raw,h)==204;assert not x['transcribe_one']()
 with x['db']() as c:assert c.execute('SELECT body,mirror FROM inbox').fetchone()[:]==('Transcripción de nota de voz: mi lectura es siete','pending');assert c.execute('SELECT media,state FROM voice_jobs').fetchone()[:]==(None,'transcribed')`;
 const r=spawnSync('python3',['-I','-c',script],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);
});
