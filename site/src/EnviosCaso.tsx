import { useEffect, useState } from 'react';

type Channel = 'WhatsApp' | 'Correo';
type Delivery = { id: string; channel: Channel; kind: 'bill' | 'request'; status: string; occurredAt: string; reference?: string | null };
type Source = { phase: 'loading' | 'ok' | 'error' | 'disabled'; rows: Delivery[] };
const statusLabel: Record<string,string> = { rejected:'Rechazado', held:'Retenido por el proveedor', pending:'Pendiente', queued:'En cola', attempted:'Intento registrado', sent:'Enviado', delivered:'Entregado', read:'Leído', opened:'Apertura detectada', bounced:'Rebotado', failed:'Fallido', delayed:'Entrega demorada', suppressed:'Suprimido', complained:'Reportado como spam', unknown:'Sin confirmación', unconfirmed:'Sin confirmación' };
const date = new Intl.DateTimeFormat('es-CL',{dateStyle:'short',timeStyle:'short',timeZone:'America/Santiago'});
const sources = [['WhatsApp','template-deliveries'],['Correo','email-deliveries']] as const;
const initial: Record<Channel,Source>={WhatsApp:{phase:'loading',rows:[]},Correo:{phase:'loading',rows:[]}};
function label(r:Delivery) {
  if(r.status==='accepted')return r.channel==='Correo'?'Aceptado por Resend':'Aceptado por Zernio';
  if(r.status==='delivered' && r.channel==='Correo')return 'Entregado al servidor de destino';
  return statusLabel[r.status]??'Sin confirmación';
}
export function EnviosCaso({caseId}:{caseId:string}) {
  const [state,setState]=useState(initial);
  useEffect(()=>{
    const controller=new AbortController(); let pending=false; setState(initial);
    const refresh=async()=>{
      if(pending)return;pending=true;
      try {await Promise.all(sources.map(async ([channel,endpoint])=>{
        try {
          const res=await fetch(`${import.meta.env.BASE_URL}api/cases/${encodeURIComponent(caseId)}/${endpoint}`,{signal:controller.signal,cache:'no-store'});
          if(res.status===401)window.dispatchEvent(new Event('alcubico-session-expired'));
          if(!res.ok)throw Error();const data=await res.json();if(!Array.isArray(data.deliveries))throw Error();
          if(!controller.signal.aborted)setState(s=>({...s,[channel]:{phase:data.enabled===false?'disabled':'ok',rows:data.deliveries.map((d:Delivery)=>({...d,channel}))}}));
        }catch{if(!controller.signal.aborted)setState(s=>({...s,[channel]:{...s[channel],phase:'error'}}));}
      }));}finally{pending=false;}
    };
    void refresh(); const timer=window.setInterval(refresh,15000);return ()=>{controller.abort();window.clearInterval(timer);};
  },[caseId]);
  const rows=Object.values(state).flatMap(s=>s.rows).sort((a,b)=>Date.parse(b.occurredAt)-Date.parse(a.occurredAt));
  return <section className="detail-section" aria-labelledby="ficha-envios-title"><div className="section-title"><h3 id="ficha-envios-title">Seguimiento de envíos</h3></div>
    {sources.map(([ch])=>state[ch].phase==='error'?<p key={ch} className="admin-meta" role="status">{ch}: no se pudo actualizar.</p>:state[ch].phase==='disabled'?<p key={ch} className="admin-meta">{ch}: seguimiento no configurado.</p>:null)}
    {!rows.length && <p className="admin-meta">{Object.values(state).some(s=>s.phase==='loading')?'Consultando envíos…':Object.values(state).some(s=>s.phase==='ok')?'Sin envíos registrados en los canales consultados.':''}</p>}
    {rows.length>0&&<ul className="envios-caso">{rows.map(r=><li key={`${r.channel}:${r.id}`}><strong>{r.kind==='bill'?'Boleta / factura':'Requerimiento de llamada'}{r.reference?` · ${r.reference}`:''}</strong><span>{r.channel} · {label(r)}</span><time dateTime={r.occurredAt}>{Number.isFinite(Date.parse(r.occurredAt))?date.format(new Date(r.occurredAt)):''}</time></li>)}</ul>}
  </section>;
}
