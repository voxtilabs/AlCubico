import { useEffect, useState } from 'react';
import { Mail } from 'lucide-react';
// WhatsApp brand asset mirrored at https://commons.wikimedia.org/wiki/File:WhatsApp_Logo_green.svg
import whatsappMark from './whatsapp-mark.svg?url';
import './envios-caso.css';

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

function ChannelIcon({ channel }: { channel: Channel }) {
  return <span className="envios-canal" role="img" aria-label={channel} title={channel}>
    {channel === 'WhatsApp'
      ? <img src={whatsappMark} width="17" height="17" alt="" />
      : <Mail size={17} strokeWidth={1.65} aria-hidden="true" />}
  </span>;
}

export function EnviosCaso({caseId,active=true}:{caseId:string;active?:boolean}) {
  const [state,setState]=useState(initial);
  useEffect(()=>{
    if(!active)return;
    const controller=new AbortController(); let pending=false;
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
  },[caseId,active]);
  const rows=Object.values(state).flatMap(s=>s.rows).sort((a,b)=>Date.parse(b.occurredAt)-Date.parse(a.occurredAt));

  const phases = Object.values(state).map(source => source.phase);
  let emptyMessage = '';
  if (!rows.length) {
    if (phases.includes('loading')) emptyMessage = 'Consultando envíos…';
    else if (phases.includes('ok')) emptyMessage = 'Sin envíos registrados en los canales consultados.';
  }

  return <section className="detail-section" aria-labelledby="ficha-envios-title">
    <div className="section-title"><h3 id="ficha-envios-title">Seguimiento de envíos</h3></div>
    {sources.map(([channel]) => {
      const phase = state[channel].phase;
      if (phase !== 'error' && phase !== 'disabled') return null;
      return <p key={channel} className="envios-aviso admin-meta" role={phase === 'error' ? 'status' : undefined}>
        <ChannelIcon channel={channel} />
        <span>{phase === 'error' ? 'No se pudo actualizar.' : 'Seguimiento no configurado.'}</span>
      </p>;
    })}
    {emptyMessage && <p className="admin-meta">{emptyMessage}</p>}
    {rows.length > 0 && <ul className="envios-lista" role="list">
      {rows.map(row => <li className="envios-fila" key={`${row.channel}:${row.id}`}>
        <ChannelIcon channel={row.channel} />
        <div>
          <strong>{row.kind === 'bill' ? 'Boleta / factura' : 'Requerimiento de llamada'}{row.reference ? ` · ${row.reference}` : ''}</strong>
          <div className="envios-meta">
            <span>{label(row)}</span>
            <time dateTime={row.occurredAt}>{Number.isFinite(Date.parse(row.occurredAt)) ? date.format(new Date(row.occurredAt)) : ''}</time>
          </div>
        </div>
      </li>)}
    </ul>}
  </section>;
}
