import { DatabaseSync } from 'node:sqlite';
import {createHash} from 'node:crypto';
import type {IncomingMessage,ServerResponse} from 'node:http';

// Source is the single-account signed webhook spool, never a user-supplied path.
type Link = {chat:string;caseId:string;accountId:string};
type Bindings = {account:string;lookup:(ids:string[],account:string)=>Promise<Link[]>};
export function inboxHandler(file:string|undefined,send:(res:ServerResponse,n:number,data:unknown)=>void,bindings?:Bindings){
  return async (req:IncomingMessage,res:ServerResponse,path:string,role:string)=>{
    if(role!=='admin')return send(res,403,{error:'forbidden'});
    if(req.method!=='GET')return send(res,405,{error:'method'});
    const base='/api/admin/whatsapp-inbox';
    const m=/^\/api\/admin\/whatsapp-inbox\/([a-f0-9]{64})$/.exec(path);
    const image=/^\/api\/admin\/whatsapp-inbox\/([a-f0-9]{64})\/images\/([a-f0-9]{64})$/.exec(path);
    if(path!==base&&!m&&!image)return send(res,404,{error:'not_found'});
    if(!file)return send(res,503,{error:'not_configured'});
    let db: DatabaseSync | undefined;
    try {
      db=new DatabaseSync(file,{readOnly:true});db.exec('PRAGMA busy_timeout=500; PRAGMA query_only=ON');
      db.function('chat_key',{deterministic:true},v=>createHash('sha256').update(String(v)).digest('hex'));
      const hasPhotos=(m||image) && db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='image_previews'").get();
      if(image){
        const photo=hasPhotos && db.prepare('SELECT p.image FROM image_previews p JOIN inbox i ON i.event=p.event WHERE p.id=? AND chat_key(i.chat)=?').get(image[2],image[1]);
        if(!photo || !(photo.image instanceof Uint8Array))return send(res,404,{error:'not_found'});
        res.writeHead(200,{'Content-Type':'image/jpeg','Content-Length':photo.image.length,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin'});res.end(Buffer.from(photo.image));return;
      }
      if(m){
        const messages=db.prepare(`SELECT event AS id, direction, at, body AS text, reply FROM inbox WHERE chat_key(chat)=? ORDER BY julianday(at) DESC, rowid DESC LIMIT 100`).all(m[1]);
        const previews=hasPhotos?db.prepare('SELECT id FROM image_previews WHERE event=? ORDER BY part LIMIT 4'):null;
        return send(res,200,{messages:messages.reverse().map(row=>({...row,images:previews?.all(row.id).map(i=>i.id)??[]}))});
      }
      const threads=db.prepare(`WITH ranked AS (SELECT chat,at,body,direction,ROW_NUMBER() OVER (PARTITION BY chat ORDER BY julianday(at) DESC,rowid DESC) AS pos,COUNT(*) OVER (PARTITION BY chat) AS count FROM inbox) SELECT chat AS providerChat,chat_key(chat) AS id,at,substr(body,1,140) AS preview,direction,count FROM ranked WHERE pos=1 ORDER BY julianday(at) DESC,id LIMIT 100`).all();
      const hasLabels=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='contact_labels'").get();
      const label=hasLabels?db.prepare('SELECT display_name FROM contact_labels WHERE chat=?'):undefined;
      const projected=threads.map(({providerChat,...rest})=>({...rest,displayName:label?.get(providerChat)?.display_name??null}));
      if (!bindings || !threads.length) return send(res,200,{threads:projected});
      const hasAliases=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chat_alias'").get();
      const alias=hasAliases?db.prepare('SELECT rest_chat FROM chat_alias WHERE account=? AND webhook_chat=?'):undefined;
      const canonical=threads.map(t=>String(alias?.get(bindings.account,t.providerChat)?.rest_chat??t.providerChat));
      db.close();db=undefined;
      let links:Link[]=[];let linkStatus='ok';
      try {links=await bindings.lookup(canonical,bindings.account);} catch {linkStatus='unavailable';}
      const byChat=new Map(links.map(({chat,caseId,accountId})=>[chat,{caseId,accountId}]));
      send(res,200,{threads:projected.map((t,i)=>({...t,linkStatus,link:byChat.get(canonical[i])??null}))});
    } catch {send(res,503,{error:'inbox_unavailable'});}finally{db?.close();}
  };
}
