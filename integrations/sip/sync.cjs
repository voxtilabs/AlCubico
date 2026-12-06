#!/usr/bin/env node
'use strict';

const { execFile } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { ingest } = require('./ingest.cjs');

function page(env, cursor) {
  const encoded = Buffer.from(JSON.stringify([env.SIP_VOXIA_TENANT, env.SIP_VOXIA_AGENT, cursor])).toString('base64');
  const sql = `WITH args AS (SELECT convert_from(decode('${encoded}','base64'),'UTF8')::jsonb v)
    SELECT json_build_object('callId',b.source_call,'caseId',b.case_id,'accountId',b.account_id)
    FROM public.omni_voice_bindings b CROSS JOIN args
    WHERE b.source_tenant=(v->>0) AND b.source_agent=(v->>1) AND b.source_call COLLATE "C">(v->>2) COLLATE "C"
      AND NOT EXISTS (SELECT 1 FROM public.sip_case_calls s WHERE s.source_tenant=b.source_tenant AND s.source_call=b.source_call)
    ORDER BY b.source_call COLLATE "C" LIMIT 32;`;
  return new Promise((resolve,reject)=>{
    const cmd=execFile('psql',['-X','-w','-qAt','-v','ON_ERROR_STOP=1'],{env:{...env,PGCONNECT_TIMEOUT:'5'},timeout:15000,maxBuffer:65536},(error,out)=>{
      if(error) return reject(new Error('pending_query_failed'));
      try {resolve(out.trim()?out.trim().split('\n').map(line=>JSON.parse(line)):[]);} catch {reject(new Error('invalid_pending_rows'));}
    });
    cmd.stdin.on('error',()=>{}); cmd.stdin.end(sql);
  });
}

async function syncPage(env,cursor='',deps={}) {
  if(env.SIP_INGEST_ENABLED!=='1' || !env.SIP_VOXIA_TENANT || !env.SIP_VOXIA_AGENT || !env.SIP_VOXIA_TRUNK || !env.PGDATABASE) throw new Error('sync_not_configured');
  const jobs=await (deps.page||page)(env,cursor);
  const counts={linked:0,pending:0,replay:0,failed:0};
  for (const job of jobs) {
    try {await (deps.ingest||ingest)(job,env,{requireBinding:true}); counts.linked++;}
    catch(e){ if(e.code==='INCOMPLETE'||e.code==='EMPTY') counts.pending++; else if(e.code==='REPLAY') counts.replay++; else counts.failed++; }
  }
  return {cursor:jobs.length===32?jobs.at(-1).callId:'',counts};
}

async function main() {
  if(process.argv.length>3 || (process.argv[2] && !['--once','--watch'].includes(process.argv[2])))throw new Error('invalid_options');
  const watch=process.argv[2]==='--watch';let cursor='',stopping=false;
  process.once('SIGTERM',()=>{stopping=true;});process.once('SIGINT',()=>{stopping=true;});
  do {
    const result=await syncPage(process.env,cursor);cursor=result.cursor;
    const counts=result.counts;
    if(!watch||counts.linked||counts.failed)console.log('sip_sync',JSON.stringify(counts));
    if(!watch&&counts.failed)process.exitCode=1;
    if(!stopping&&watch)await delay(cursor?250:10000);
  } while(!stopping&&(watch||cursor));
}
if(require.main===module)main().catch(()=>{console.error('sip_sync_failed');process.exitCode=1;});
module.exports={syncPage};
