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
