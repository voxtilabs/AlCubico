import type {IncomingMessage,ServerResponse} from 'node:http';

type Options={env:NodeJS.ProcessEnv;send:(r:ServerResponse,n:number,d:unknown)=>void;read:(r:IncomingMessage)=>Promise<unknown>;accountExists:(id:string)=>Promise<boolean>;fetchImpl?:typeof fetch};
type User={id:string;email?:string;email_confirmed_at?:string|null;app_metadata?:{alcubico?:{role?:string;account_id?:string;disabled?:boolean;name?:string}}};
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const scope=(u:User)=>u.app_metadata?.alcubico;
const project=(u:User)=>({id:u.id,email:u.email,name:scope(u)?.name||'',accountId:scope(u)?.account_id,active:scope(u)?.disabled!==true,confirmed:Boolean(u.email_confirmed_at)});
// Only dedicated user managers may administer *client* identities. Operator accounts are never targets.
export function makeAdminUsuarios({env,send,read,accountExists,fetchImpl=fetch}:Options){
 return async (req:IncomingMessage,res:ServerResponse,path:string,principal:{role:string;manageUsers?:boolean})=>{
  const reply=(n:number,d:unknown)=>send(res,n,d);
  if(principal.role!=='admin'||principal.manageUsers!==true)return reply(403,{error:'No tienes permiso para administrar accesos.'});
  const target=/^\/api\/admin\/usuarios\/([^/]+)$/.exec(path)?.[1];
  if(path!=='/api/admin/usuarios'&&(!target||!uuid.test(target)))return reply(404,{error:'No encontrado.'});
  const key=env.ALCUBICO_AUTH_ADMIN_KEY,root=env.ALCUBICO_GOTRUE_URL;
  if(env.ALCUBICO_USER_ADMIN!=='1'||!key||!root)return reply(503,{error:'Gestión de accesos no configurada.'});
  const failed=(status:number,message:string)=>Object.assign(new Error(message),{status});
  try{
   const api=new URL(root);if(api.username||api.password||api.search||api.hash||!(api.protocol==='https:'||(api.protocol==='http:'&&['localhost','127.0.0.1'].includes(api.hostname))))throw failed(503,'Configuración de identidad inválida.');
   const call=async(url:string,method='GET',body?:object)=>{const r=await fetchImpl(root.replace(/\/$/,'')+url,{method,redirect:'error',signal:AbortSignal.timeout(6500),headers:{authorization:'Bearer '+key,apikey:key,'content-type':'application/json'},body:body?JSON.stringify(body):undefined}); if(!r.ok)throw failed(r.status===404?404:[400,409,422].includes(r.status)?409:503,r.status===404?'Usuario no encontrado.':[400,409,422].includes(r.status)?'El proveedor rechazó los datos o el correo ya está registrado.':'Servicio de identidad no disponible.');return r.json();};
   if(req.method==='GET'&&!target){const page=Number(new URL(req.url??path,'http://localhost').searchParams.get('page')||1);if(!Number.isInteger(page)||page<1||page>10000)return reply(400,{error:'Página inválida.'});const out=await call(`/admin/users?page=${page}&per_page=50`);if(!Array.isArray(out.users))throw failed(503,'Respuesta de identidad inválida.');return reply(200,{users:(out.users as User[]).filter(u=>scope(u)?.role==='client').map(project),page,hasMore:out.users.length===50});}
   if(!((req.method==='POST'&&!target)||(['PATCH','DELETE'].includes(req.method||'')&&target)))return reply(405,{error:'Método no permitido.'});
   let current:User|undefined;
   if(target){current=await call('/admin/users/'+target);if(!current||current.id!==target||scope(current)?.role!=='client')return reply(404,{error:'Usuario no encontrado.'});}
   if(req.method==='DELETE'){await call('/admin/users/'+target,'PUT',{app_metadata:{...current!.app_metadata,alcubico:{...scope(current!),disabled:true}}});return reply(200,{ok:true});}
   const b=await read(req) as {name?:unknown;accountId?:unknown;email?:unknown;active?:unknown};
   if(!b||typeof b.name!=='string'||!b.name.trim()||b.name.length>100||/[\x00-\x1f]/.test(b.name)||typeof b.accountId!=='string'||!/^WX-\d{6}$/.test(b.accountId))return reply(400,{error:'Revisa el nombre y el número de cuenta.'});
   if(!await accountExists(b.accountId))return reply(400,{error:'La cuenta de servicio no existe.'});
   const meta={role:'client',account_id:b.accountId,name:b.name.trim(),disabled:target?b.active===false:false};
   if(target){if(typeof b.active!=='boolean')return reply(400,{error:'Falta el estado del acceso.'});await call('/admin/users/'+target,'PUT',{app_metadata:{...current!.app_metadata,alcubico:meta}});return reply(200,{ok:true});}
   if(typeof b.email!=='string'||b.email.length>254||!/^\S+@[^\s@]+\.[^\s@]+$/.test(b.email))return reply(400,{error:'Correo inválido.'});
   const password=(b as {password?:unknown}).password;
   if(typeof password!=='string'||password.length<14||password.length>128)return reply(400,{error:'La contraseña inicial debe tener entre 14 y 128 caracteres.'});
   // Administrative provisioning for a vetted client, not public registration. No implicit email or role upgrades.
   const user=await call('/admin/users','POST',{email:b.email.trim(),password,email_confirm:true,app_metadata:{alcubico:meta}});if(!uuid.test(user.id))throw failed(503,'No se pudo confirmar el alta.');return reply(201,{id:user.id});
  }catch(e){const err=e as Error&{status?:number};return reply(err.status||503,{error:err.status?err.message:'No se pudo completar la operación.'});}
 };
}
