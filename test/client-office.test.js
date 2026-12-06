'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {execFileSync,spawnSync}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {makeOffice}=require('../client-office.mts');
const root=join(__dirname,'..');
const fixtures=JSON.parse(readFileSync(join(root,'fixtures/oficina/cuenta.json')));
function handler(query){
 const route=makeOffice({query,send:(r,status,body)=>Object.assign(r,{status,body})});
 return async (principal,path='/api/client-office')=>{
  const r={writeHead(status,headers){Object.assign(this,{status,headers});},end(body){this.body=body;}};
  await route({method:'GET'},r,path,principal);return r;
 };
}
test('oficina usa la cuenta de sesión y no solicita eventos de conversación',async()=>{
 const get=handler(async sql=>{assert.match(sql,/WX-854859/);assert.doesNotMatch(sql,/case_events|sip_case_calls|omni_wa_messages/);return '{}';});
 assert.equal((await get({role:'admin',accountId:null})).status,403);
 assert.equal((await get({role:'client',accountId:fixtures.account.accountId})).status,200);
});
test('seis PDF distinguen consumo, importe del período y estado de pago',()=>{
 assert.deepEqual(fixtures.bills.map(b=>b.paymentStatus),['paid','paid','paid','paid','paid','unpaid']);
 for(const [i,b] of fixtures.bills.entries()){
  assert.equal(b.current-b.previous,b.volume);if(i)assert.equal(fixtures.bills[i-1].current,b.previous);
  assert.equal(b.lines.reduce((n,[,q,rate])=>n+q*rate,0),b.serviceAmountClp);assert.equal(b.totalClp,b.serviceAmountClp);
  assert.equal(readFileSync(join(root,'fixtures/oficina',b.pdf)).subarray(0,5).toString(),'%PDF-');
 }
});
test('datos, PDF y foto propios; sin acceso al mismo UUID desde otra cuenta', {skip:process.env.OFFICE_TEST_POSTGRES!=='1',timeout:50000}, async t=>{
 const name='waterx-office-'+randomUUID();const args=['--host','unix:///var/run/docker.sock'];
 const docker=(cmd,input)=>execFileSync('docker',[...args,...cmd],{input,encoding:'utf8',timeout:15000,stdio:['pipe','pipe','pipe']});
 docker(['run','--rm','-d','--pull=never','--network','none','--name',name,'--tmpfs','/var/lib/postgresql/data','-e','POSTGRES_HOST_AUTH_METHOD=trust','postgres:16-alpine']);t.after(()=>docker(['rm','-f',name]));
 for(let i=0;i<100;i++){if(spawnSync('docker',[...args,'exec',name,'pg_isready','-h','127.0.0.1','-U','postgres']).status===0)break;await delay(100);}
 const sql=q=>docker(['exec','-i',name,'psql','-U','postgres','-XqAt','-v','ON_ERROR_STOP=1'],q);
 for(const f of ['db/schema.sql','db/client-office.sql'])sql(readFileSync(join(root,f),'utf8'));
 sql(execFileSync('python3',['-I',join(root,'tools/cargar_facturas_ejemplo.py'),join(root,'fixtures/oficina')],{encoding:'utf8'}));
 const own={role:'client',accountId:fixtures.account.accountId}, other={role:'client',accountId:'WX-000002'};
 sql(`INSERT INTO accounts VALUES ('WX-000002','X','X','X','X')`);
 const img='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aKGQAAAAASUVORK5CYII=';
 const photo=sql(`INSERT INTO client_meter_photos (account_id,reading_id,taken_at,mime,picture) SELECT account_id,reading_id,taken_at,'image/png',decode('${img}','base64') FROM readings ORDER BY taken_at DESC LIMIT 1 RETURNING id`).trim();
 const {makeGestion}=require('../admin-gestion.mts');const g=makeGestion(async q=>sql(q),(res,status,body)=>Object.assign(res,{status,body}));const res={};
 await g({method:'GET',url:'/?period=2026-11'},res,'cobranza','admin');assert.equal(res.status,200);assert.equal(res.body.rows[0].totalClp,26226);assert.equal(res.body.rows[0].paymentStatus,'unpaid');
 await g({method:'GET',url:'/?period=2026-11'},res,'lecturas','admin');assert.equal(res.body.rows[0].deltaM3,18);assert.equal(res.body.rows[0].photos,1);
 sql(`INSERT INTO readings VALUES ('R-202612-854859','${own.accountId}','2026-12-30T14:00:00Z',0,'m3',false)`);
 await g({method:'GET',url:'/?period=2026-12'},res,'lecturas','admin');assert.equal(res.body.rows[0].deltaM3,null);assert.equal(res.body.rows[0].result,'ilegible');
 sql(`INSERT INTO client_bills (account_id,kind,folio,period,due_date,total_clp,payment_status) VALUES ('${other.accountId}','boleta','future-fixture','2099-11-01','2099-12-19',100,'unpaid')`);
 await g({method:'GET',url:'/?period=2099-11'},res,'cobranza','admin');assert.equal(res.body.rows[0].overdue,false);
 sql(`DELETE FROM client_bills WHERE account_id='${other.accountId}' AND folio='future-fixture'`);
 for(const file of ['integrations/sip/schema.sql','integrations/omni/schema.sql'])sql(readFileSync(join(root,file),'utf8'));
 const store=require('../integrations/omni/store.cjs').crearStore({query:async q=>sql(q)});const e={sourceAccount:'test-provider',sourceChat:'test-chat',sourceMessage:'w1',text:'mi factura',at:'2026-12-06T10:00:00Z'};
 assert.equal(await store.customerFacts(e),null);
 sql(`INSERT INTO omni_wa_bindings(account_id,case_id,zernio_account,zernio_chat,active) VALUES ('${own.accountId}','C-202611-854859','test-provider','test-chat',true)`);
 await store.inbound(e);const facts=await store.customerFacts(e);assert.equal(facts.documentos_ultimos_6[0].total_clp,26226);assert.equal(facts.documentos_ultimos_6[0].pago,'unpaid');assert.equal(facts.lecturas_ultimas_3[0].m3,null);assert.equal(facts.caso.folio,'C-202611-854859');assert.doesNotMatch(JSON.stringify(facts),/Pasaje|Comunidad|Historial privado/);
 assert.equal(await store.customerFacts({...e,sourceChat:'other'}),null);
 const get=handler(async q=>sql(q));const overview=await get(own);assert.equal(overview.status,200);assert.equal(overview.body.bills.length,6);assert.equal(overview.body.photos[0].id,photo);assert.equal(overview.body.cases.length,1);assert.equal(overview.body.cases[0].events,undefined);
 const bill=overview.body.bills[0];const billPath=`/api/client-office/bills/${bill.id}/pdf`, photoPath=`/api/client-office/photos/${photo}`;
 const pdf=await get(own,billPath);assert.equal(pdf.status,200);assert.match(pdf.headers['Content-Disposition'],/^attachment/);assert.deepEqual(pdf.body,readFileSync(join(root,'fixtures/oficina/2026-11.pdf')));
 assert.equal((await get(other,billPath)).status,404);assert.equal((await get(other,photoPath)).status,404);assert.deepEqual((await get(own,photoPath)).body,Buffer.from(img,'base64'));assert.equal((await get(other)).body.bills.length,0);
 sql(`UPDATE client_bills SET pdf=NULL,payment_status='unknown' WHERE id='${bill.id}'`);assert.equal((await get(own,billPath)).status,404);assert.equal((await get(own)).body.bills[0].paymentStatus,'unknown');
});
