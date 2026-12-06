const test = require('node:test');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');

test('el nombre visible procede del remitente entrante firmado y no cambia por un eco o reintento viejo', () => {
  const program = String.raw`import tempfile,os,json,hmac,hashlib,datetime as dt,runpy
with tempfile.TemporaryDirectory() as d:
 os.environ.update(WHATSAPP_ZERNIO_ACCOUNT_ID='a',INGRESS_HMAC_SECRET='x'*32,INGRESS_DB=d+'/db',INGRESS_SINCE='0');r=runpy.run_path('integrations/zernio-ingress/receiver.py');r['prepare']();now=dt.datetime.now(dt.timezone.utc)
 def event(i,age,name,out=False):
  at=(now-dt.timedelta(seconds=age)).isoformat();x={'event':'message.sent' if out else 'message.received','id':str(i),'account':{'id':'a'},'message':{'text':'fixture','platform':'whatsapp','direction':'outgoing' if out else 'incoming','conversationId':'chat','platformMessageId':'m'+str(i),'sentAt':at,'sender':{'id':'12025550123','phoneNumber':'+12025550123','name':name}},'conversation':{'id':'chat','participantId':'12025550123'}};b=json.dumps(x).encode();assert r['accept'](b,{'X-Zernio-Signature':hmac.new(b'x'*32,b,'sha256').hexdigest()})==204
 event(1,2,'  Sol‮   Río ');event(2,7,'Anterior');event(3,0,'Empresa',True)
 with r['db']() as db: assert db.execute('SELECT display_name FROM contact_labels').fetchone()[0]=='Sol Río'
 assert r['display_name']('+1 202 555 0123') is None`;
  const result=spawnSync('python3',['-I','-c',program],{encoding:'utf8'});assert.equal(result.status,0,result.stderr);
});
