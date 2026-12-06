import { useEffect, useState } from 'react';

type Delivery = { id: string; kind: 'bill' | 'request'; status: string; occurredAt: string; reference?: string | null };
const statusLabel: Record<string,string> = { rejected:'Rechazado', held:'Retenido por el proveedor', pending:'Pendiente', queued:'En cola', attempted:'Intento registrado', accepted:'Aceptado por Zernio', sent:'Enviado', delivered:'Entregado', read:'Leído', failed:'Fallido', unknown:'Sin confirmación', unconfirmed:'Sin confirmación' };
const date = new Intl.DateTimeFormat('es-CL', {dateStyle:'short',timeStyle:'short',timeZone:'America/Santiago'});

export function EnviosCaso({caseId}:{caseId:string}) {
  const [rows,setRows]=useState<Delivery[]>([]);
  const [phase,setPhase]=useState<'loading'|'ok'|'error'|'disabled'>('loading');
  useEffect(()=>{
    const controller=new AbortController(); let pending=false;
    const refresh=async()=>{
      if(pending)return;pending=true;
      try {
        const res=await fetch(`${import.meta.env.BASE_URL}api/cases/${encodeURIComponent(caseId)}/template-deliveries`,{signal:controller.signal,cache:'no-store'});
        if(res.status===401)window.dispatchEvent(new Event('alcubico-session-expired'));
        if(!res.ok)throw Error(); const data=await res.json(); if(!Array.isArray(data.deliveries))throw Error();
        if(!controller.signal.aborted){setRows(data.deliveries);setPhase(data.enabled===false?'disabled':'ok');}
      }catch{if(!controller.signal.aborted)setPhase('error');}finally{pending=false;}
    };
    void refresh();const timer=window.setInterval(refresh,15000);
    return ()=>{controller.abort();window.clearInterval(timer);};
  },[caseId]);
  return <section className="detail-section" aria-labelledby="ficha-envios-title"><div className="section-title"><h3 id="ficha-envios-title">Envíos por WhatsApp</h3></div>
    {phase==='error'&&<p className="admin-meta" role="status">No se pudo actualizar el seguimiento.</p>}
    {!rows.length && phase!=='error' && <p className="admin-meta">{phase==='loading'?'Consultando envíos…':phase==='disabled'?'Seguimiento aún no configurado.':'Sin envíos de boletas ni requerimientos registrados en este caso.'}</p>}
    {rows.length>0&&<ul className="envios-caso">{rows.map(r=><li key={r.id}><strong>{r.kind==='bill'?'Boleta':'Requerimiento de llamada'}{r.reference?` · ${r.reference}`:''}</strong><span>{statusLabel[r.status]??'Sin confirmación'}</span><time dateTime={r.occurredAt}>{Number.isFinite(Date.parse(r.occurredAt))?date.format(new Date(r.occurredAt)):''}</time></li>)}</ul>}
  </section>;
}
