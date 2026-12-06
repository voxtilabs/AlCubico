'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const {readFileSync,writeFileSync,mkdtempSync,rmSync}=require('node:fs');
const {DatabaseSync}=require('node:sqlite');
const {tmpdir}=require('node:os');
const {syncPage}=require('../integrations/sip/sync.cjs');
const {resolve}=require('node:path');
const {makeOmniRoutes}=require('../integrations/omni/routes.cjs');

test('WhatsApp -> Voxia durante llamada -> WhatsApp posterior con un mismo caso y PostgreSQL real', {skip:process.env.OMNI_E2E_PG!=='1',timeout:45000},async t=>{
 const name='waterx-omni-test-'+randomUUID();
 function docker(args,input){return spawnSync('docker',['--host','unix:///var/run/docker.sock',...args],{input,encoding:'utf8',timeout:12000});}
 assert.equal(docker(['run','--pull=never','-d','--rm','--name',name,'--network','none','-e','POSTGRES_HOST_AUTH_METHOD=trust','postgres:16-alpine']).status,0);
 t.after(()=>docker(['rm','-f',name]));
 const query=async sql=>{const r=docker(['exec','-i',name,'psql','-X','-qAt','-U','postgres','-v','ON_ERROR_STOP=1'],sql);if(r.status!==0)throw Error('test database failed');return r.stdout;};
 for(let i=0;i<100;i++){if(docker(['exec',name,'pg_isready','-h','127.0.0.1','-U','postgres']).status===0)break;await delay(100);}
 for(const f of ['db/schema.sql','integrations/sip/schema.sql','integrations/omni/schema.sql'])await query(readFileSync(resolve(__dirname,'..',f),'utf8'));
 await query(`INSERT INTO accounts VALUES ('WX-000001','Fixture','Fixture','meter','tarifa'); INSERT INTO cases(case_id,account_id,subject,subject_key) VALUES ('C-202612-000001','WX-000001','Consulta','consulta'); INSERT INTO omni_wa_bindings VALUES ('WX-000001','C-202612-000001','zernio-test','chat-test',true); INSERT INTO omni_voice_bindings VALUES ('tenant','agent','call-test','C-202612-000001','WX-000001',now());`);
 const env={ALCUBICO_OMNI_ENABLED:'1',OMNI_WHATSAPP_TOKEN:'w'.repeat(32),OMNI_VOXIA_TOKEN:'v'.repeat(32),SIP_VOXIA_AGENT:'agent',SIP_VOXIA_TENANT:'tenant',OMNI_ZERNIO_ACCOUNT:'zernio-test'};
 const route=makeOmniRoutes({env,query,send:(res,status,data)=>Object.assign(res,{status,data}),readBody:req=>req.body});
 const call=async(channel,op,body)=>{const res={};await route({method:'POST',headers:{authorization:'Bearer '+(channel==='voxia'?env.OMNI_VOXIA_TOKEN:env.OMNI_WHATSAPP_TOKEN),'x-voxia-call-id':body.call_id},body},res,`/api/omni/${channel}/${op}`);assert.equal(res.status,200);return res.data;};
 const msg={sourceAccount:'zernio-test',sourceChat:'chat-test',sourceMessage:'w1',at:'2026-12-06T01:00:00Z',text:'La foto del medidor tiene reflejo.'};
 assert.equal((await call('whatsapp','received',msg)).linked,true);
 const v=await call('voxia','lookup',{operation:'lookup',tenant_id:'tenant',call_id:'call-test'});
 assert.equal(v.historial_whatsapp.at(-1).text,msg.text);
 assert.equal((await call('voxia','lookup',{operation:'lookup',tenant_id:'tenant',call_id:'unbound'})).estado,'llamada_no_vinculada');
 const dir=mkdtempSync(resolve(tmpdir(),'omni-sip-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const sqlitePath=resolve(dir,'voxia.sqlite3'); const db=new DatabaseSync(sqlitePath); t.after(()=>db.close());
 db.exec(`CREATE TABLE calls(id TEXT,tenant_id TEXT,agent_id TEXT,channel TEXT,started REAL,ended REAL,status TEXT);
 CREATE TABLE turns(id INTEGER PRIMARY KEY,call_id TEXT,tenant_id TEXT,role TEXT,text TEXT,created REAL);`);
 const at=Date.parse('2026-12-06T01:01:00Z')/1000;
 db.prepare('INSERT INTO calls VALUES (?,?,?,?,?,?,?)').run('call-test','tenant','agent','PJSIP/trunk-test-00af',at,null,'active');
 writeFileSync(resolve(dir,'psql'),'#!/bin/sh\nexec docker --host unix:///var/run/docker.sock exec -i "$OMNI_TEST_CONTAINER" psql -U postgres "$@"\n',{mode:0o700});
 const syncEnv={PATH:dir+':'+process.env.PATH,OMNI_TEST_CONTAINER:name,PGDATABASE:'postgres',SIP_INGEST_ENABLED:'1',SIP_VOXIA_TENANT:'tenant',SIP_VOXIA_AGENT:'agent',SIP_VOXIA_TRUNK:'trunk-test',SIP_VOXIA_DB:sqlitePath};
 assert.equal((await syncPage(syncEnv)).counts.pending,1);
 db.prepare("UPDATE calls SET ended=?,status='completed' WHERE id='call-test'").run(at+8);
 db.prepare('INSERT INTO turns VALUES (1,?,?,?,?,?)').run('call-test','tenant','assistant','Revisaremos la lectura manualmente',at+2);
 assert.deepEqual((await syncPage(syncEnv)).counts,{linked:1,pending:0,replay:0,failed:0});
 assert.deepEqual((await syncPage(syncEnv)).counts,{linked:0,pending:0,replay:0,failed:0});
 const later=await call('whatsapp','received',{...msg,sourceMessage:'w2',text:'¿Qué acordamos?',at:'2026-12-06T01:03:00Z'});
 assert.deepEqual(later.history.map(row=>row.channel),['whatsapp','sip','whatsapp']);assert.match(later.history[1].text,/manualmente/);
 assert.equal((await call('whatsapp','received',{...msg,sourceChat:'unbound'})).linked,false);
});
