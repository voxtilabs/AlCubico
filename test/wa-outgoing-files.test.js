const test = require('node:test');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');

test('un pedido corto de foto, informe o boleta se resuelve con el archivo; negaciones, pedidos de llamada y charla no', () => {
  const program = String.raw`import runpy,datetime as dt,base64
from zoneinfo import ZoneInfo
f=runpy.run_path('integrations/zernio-ingress/outgoing_files.py');i=f['intent']
for t,k in {'Mándame la foto del medidor':'photo','me puedes enviar la boleta':'bill','ENVÍAME LA BOLETA DE NOVIEMBRE POR FAVOR':'bill','la foto porfa':'photo','mándame el informe en pdf':'report','buenas, quiero ver la ultima boleta':'bill'}.items():assert i(t)==k,(t,i(t))
for t in ['no me mandes la foto','me puedes llamar?','llámenme','mandame la boleta y llamenme','cuánto debo','hola','sin foto']:assert i(t) is None,(t,i(t))
now=dt.datetime(2026,12,6,tzinfo=ZoneInfo('America/Santiago'));assert f['bill_period']('boleta de noviembre',now)=='2026-11' and f['bill_period']('la boleta de enero',now)=='2026-01' and f['bill_period']('boleta',now) is None
pdf=base64.b64encode(b'%PDF-1.4\n').decode();assert f['document']({'content':pdf})[1]=='application/pdf'
try:f['document']({'content':base64.b64encode(b'<html>').decode()});raise SystemExit('aceptó un archivo que no es PDF')
except ValueError:pass
try:f['photo']({'mime':'image/jpeg','content':base64.b64encode(b'GIF89a').decode()});raise SystemExit('aceptó una imagen que no es JPEG')
except ValueError:pass
assert 'noviembre 2026' in f['bill_caption']({'folio':'D','periodo':'2026-11','total_clp':26226,'pago':'unpaid','vencimiento':'2026-12-20'})`;
  const result = spawnSync('python3', ['-I', '-c', program], {encoding: 'utf8'});
  assert.equal(result.status, 0, result.stderr);
});

test('reconoce pedidos de boleta en distintas formas y en ráfagas; rechaza negaciones y pedidos de llamada', () => {
  const program = String.raw`import runpy
f=runpy.run_path('integrations/zernio-ingress/outgoing_files.py');i=f['intent']
ok={'me mandas la boleta?':'bill','puedes mandarme la boleta':'bill','me envías mi boleta':'bill','me puedes mandar mi boleta porfa':'bill','necesito mi boleta':'bill','y la boleta?':'bill','boleta':'bill','la boleta de noviembre':'bill','mándame la cuenta del agua':'bill','me llegó la boleta?':'bill','buenas tardes quiero ver mi factura impaga':'bill','dame una captura':'photo','envíame el informe en pdf':'report'}
for t,k in ok.items():assert i(t)==k,(t,i(t))
for t in ['no me mandes la boleta','mándame la boleta y llámame','me puedes llamar?','cuánto debo','hola','mi cuenta','ni la boleta']:assert i(t) is None,(t,i(t))
assert i('hola me mandas la boleta',['hola','me mandas la boleta?'])=='bill'
assert i('x',['mandame la boleta','no, mejor llámame']) is None`;
  const result = spawnSync('python3', ['-I', '-c', program], {encoding: 'utf8'});
  assert.equal(result.status, 0, result.stderr);
});

test('si Zernio no confirma el adjunto, el cliente recibe un texto con la oficina y el PDF no se reenvía', () => {
  const program = String.raw`import runpy,tempfile,datetime as dt,time,os,base64
with tempfile.TemporaryDirectory() as tmp:
 os.environ.update(WHATSAPP_ZERNIO_ACCOUNT_ID='acct',INGRESS_HMAC_SECRET='s'*32,INGRESS_DB=tmp+'/db',INGRESS_SINCE='0',WHATSAPP_ZERNIO_API_KEY='test',OMNI_WHATSAPP_TOKEN='test')
 x=runpy.run_path('integrations/zernio-ingress/receiver.py');x['prepare']();at=dt.datetime.now(dt.timezone.utc).isoformat();texts=[];files=[]
 pdf=base64.b64encode(b'%PDF-1.4 prueba').decode()
 def post(url,obj,h,limit=0):
  if url.endswith('/received'):return {'linked':True,'facts':{'caso':{'folio':'C-202612-000009'}}}
  if url.endswith('/bill'):return {'caseId':'C-202612-000009','bill':{'folio':'F','periodo':'2026-11','total_clp':1,'pago':'unpaid','vencimiento':'2026-12-20','content':pdf}}
  if url.endswith('/messages'):texts.append(obj['message']);return {'success':True,'data':{'messageId':'out'+str(len(texts))}}
  return {'ok':True}
 def send(*a):files.append(a);return {}
 x['tick'].__globals__['post']=post;x['tick'].__globals__['FILES']=dict(x['tick'].__globals__['FILES'],send=send)
 with x['db']() as db:db.execute("INSERT INTO inbox VALUES ('e','m','chat','incoming',?,'me mandas la boleta?',1,?,'linked','pending')",(at,time.time()-20))
 x['tick']();x['tick']()
 assert len(files)==1,files
 assert len(texts)==1 and 'oficina' in texts[0],texts
 with x['db']() as db:assert db.execute("SELECT reply FROM inbox WHERE event='e'").fetchone()[0]=='file_uncertain'`;
  const result = spawnSync('python3', ['-I', '-c', program], {encoding: 'utf8'});
  assert.equal(result.status, 0, result.stderr);
});
