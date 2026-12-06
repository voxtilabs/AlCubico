import {useEffect,useRef,useState,type FormEvent} from 'react';

const labels:Record<string,string>={queued:'En cola',sending:'Enviando a WhatsApp…',accepted:'Respuesta aceptada por Zernio',uncertain:'Envío sin confirmar. Revisa el hilo antes de volver a escribir.',expired:'No se envió. La ventana de atención o la solicitud venció.'};
export function ResponderChat({id}:{id:string}){
 const [open,setOpen]=useState(false),[text,setText]=useState(''),[status,setStatus]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const ticket=useRef(''),lock=useRef(false),input=useRef<HTMLTextAreaElement>(null),trigger=useRef<HTMLButtonElement>(null);
 const base=`${import.meta.env.BASE_URL}api/admin/whatsapp-inbox/${id}/replies`;
 useEffect(()=>{if(open)input.current?.focus();},[open]);
 useEffect(()=>{if(!['queued','sending'].includes(status))return;const ctrl=new AbortController();let polling=false;
   async function refresh(){if(polling)return;polling=true;try{const r=await fetch(`${base}/${ticket.current}`,{signal:ctrl.signal,cache:'no-store'});if(r.status===401)window.dispatchEvent(new Event('alcubico-session-expired'));if(!r.ok)throw Error();const data=await r.json();if(!ctrl.signal.aborted){setStatus(data.status);setError('');if(data.status==='accepted'){setText('');setOpen(false);}}}catch{if(!ctrl.signal.aborted)setError('No se pudo actualizar el estado. No repitas el envío.');}finally{polling=false;}}
   void refresh();const timer=setInterval(refresh,2000);return()=>{clearInterval(timer);ctrl.abort();};},[base,status]);
 async function submit(e:FormEvent){e.preventDefault();if(lock.current||!text.trim()||['queued','sending','uncertain'].includes(status))return;lock.current=true;setBusy(true);setError('');
   try{ticket.current ||= crypto.randomUUID();const r=await fetch(base,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:ticket.current,text:text.trim()})});if(r.status===401)window.dispatchEvent(new Event('alcubico-session-expired'));const d=await r.json();if(!r.ok)throw Error(d.error==='window_closed'?'La ventana de WhatsApp está cerrada. Espera un mensaje del contacto.':d.error==='not_direct'?'Solo se puede responder a un chat individual verificado.':'No se pudo confirmar la solicitud. Si reintentas, se usará el mismo identificador.');setStatus(d.status);if(d.status==='accepted'){setText('');setOpen(false);}}
   catch(e){setError(e instanceof Error?e.message:'No se pudo confirmar la solicitud.');}finally{lock.current=false;setBusy(false);}}
 const locked=busy||['sending','queued','uncertain'].includes(status);
 return <div className="wa-compose">{open?<form onSubmit={submit}><label>Mensaje de Operaciones<textarea ref={input} rows={2} maxLength={1500} value={text} readOnly={locked} onChange={e=>{setText(e.target.value);ticket.current='';setError('');setStatus('');}}/></label><div><button type="submit" disabled={!text.trim()||locked}>Enviar por WhatsApp</button><button type="button" onClick={()=>{setOpen(false);requestAnimationFrame(()=>trigger.current?.focus());}}>Cerrar</button></div></form>:<button ref={trigger} type="button" onClick={()=>{if(!['queued','sending'].includes(status)){ticket.current='';setStatus('');setError('');}setOpen(true);}}>Responder por WhatsApp</button>}
 {status&&<p role="status">{labels[status]??'Sin confirmación'}</p>}{error&&<p role="alert">{error}</p>}</div>;
}
