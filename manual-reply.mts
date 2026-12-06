import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import type {IncomingMessage,ServerResponse} from 'node:http';
const route=/^\/api\/admin\/whatsapp-inbox\/([a-f0-9]{64})\/replies(?:\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}))?$/;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export function manualReply(file:string|undefined,read:(r:IncomingMessage)=>Promise<unknown>,send:(r:ServerResponse,status:number,data:unknown)=>void){
  return async(req:IncomingMessage,res:ServerResponse,path:string,role:string)=>{
    const m=route.exec(path);if(!m)return false;
    const answer=(n:number,d:unknown)=>{send(res,n,d);return true;};
    if(role!=='admin')return answer(403,{error:'forbidden'});
    if(!file)return answer(503,{error:'unavailable'});
    if(!((req.method==='POST'&&!m[2])||(req.method==='GET'&&m[2])))return answer(405,{error:'method'});
    let db:DatabaseSync|undefined;
    try{
      let id=m[2],text='';
      if(req.method==='POST'){
        if(req.headers['content-type']?.split(';')[0]!=='application/json')return answer(415,{error:'json_required'});
        const body=await read(req) as {id?:unknown;text?:unknown}|null;
        if(typeof body?.id!=='string'||!uuid.test(body.id)||typeof body.text!=='string'||!body.text.trim()||Array.from(body.text.trim()).length>1500||/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(body.text))return answer(400,{error:'invalid_reply'});
        id=body.id;text=body.text.trim();
      }
      db=new DatabaseSync(file,{readOnly:req.method==='GET'});db.exec('PRAGMA busy_timeout=1500');
      db.function('chat_key',{deterministic:true},v=>createHash('sha256').update(String(v)).digest('hex'));
      if(req.method==='POST')db.exec('BEGIN IMMEDIATE');
      const old=db.prepare('SELECT id,chat_key(chat) AS thread,status,body FROM operator_outbox WHERE id=?').get(id);
      if(old){if(old.thread!==m[1]||(req.method==='POST'&&old.body!==text))return answer(409,{error:'conflict'});return answer(200,{id,status:old.status});}
      if(req.method==='GET')return answer(404,{error:'not_found'});
      const chat=db.prepare("SELECT chat,at,direct FROM inbox WHERE direction='incoming' AND chat_key(chat)=? ORDER BY julianday(at) DESC,rowid DESC LIMIT 1").get(m[1]);
      if(!chat||chat.direct!==1)return answer(403,{error:'not_direct'});
      const age=Date.now()-Date.parse(String(chat.at));if(!Number.isFinite(age)||age< -60000||age>=86400000)return answer(409,{error:'window_closed'});
      db.prepare("INSERT INTO operator_outbox(id,chat,body,created,status) VALUES(?,?,?,?, 'queued')").run(id,chat.chat,text,Date.now()/1000);db.exec('COMMIT');return answer(202,{id,status:'queued'});
    }catch{return answer(503,{error:'unavailable'});}finally{db?.close();}
  };
}
