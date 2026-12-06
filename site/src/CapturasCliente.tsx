import { useEffect, useRef, useState } from 'react';
import { cuentaConTelemetria, endpointTelemetria, useTelemetriaOficina } from './telemetria-oficina';

type Photo = {id:string; at:string};
const date = new Intl.DateTimeFormat('es-CL',{dateStyle:'short',timeStyle:'short',timeZone:'America/Santiago'});

/** Una imagen que no carga no rompe la página: se reemplaza por un aviso. */
function Foto({src,alt}:{src:string;alt:string}) {
  const [broken,setBroken]=useState(false);
  if (broken) return <span className="gestion-captura-rota" role="img" aria-label={alt}>No se pudo cargar la imagen</span>;
  return <a href={src} target="_blank" rel="noreferrer"><img loading="lazy" src={src} alt={alt} onError={()=>setBroken(true)} /></a>;
}

export function Galeria({account,titulo=account,textoVacio='No hay capturas registradas para este suministro.'}:{account:string;titulo?:string|null;textoVacio?:string}) {
  const base=`${import.meta.env.BASE_URL}api/admin/capturas/${account}`;
  const [local,setLocal]=useState<Photo[]|null>(null),[error,setError]=useState(false),[attempt,retry]=useState(0);
  const meter=useTelemetriaOficina(account);
  useEffect(()=>{const ac=new AbortController();setError(false);setLocal(null);
    fetch(base,{signal:ac.signal,cache:'no-store'}).then(async r=>{if(r.status===401)window.dispatchEvent(new Event('alcubico-session-expired'));if(!r.ok)throw Error();const v=await r.json();if(!Array.isArray(v.photos))throw Error();if(!ac.signal.aborted)setLocal(v.photos);}).catch(()=>{if(!ac.signal.aborted)setError(true);});return ()=>ac.abort();},[base,attempt]);
  const photos=(local??[]).map(x=>({src:`${base}/${encodeURIComponent(x.id)}`,at:x.at,label:'Archivo del suministro'}));
  if(meter.data) for(const x of meter.data.fotos) photos.push({src:`${endpointTelemetria}/foto/${encodeURIComponent(x.id)}.jpg`,at:x.fecha,label:x.estado==='validada'?'Lectura validada':'En revisión'});
  photos.sort((a,b)=>Date.parse(b.at)-Date.parse(a.at));
  const loading=(!local&&!error)||(account===cuentaConTelemetria&&!meter.data&&!meter.failed);
  return <section className="gestion-galeria" aria-label={`Capturas de ${account}`}>
    {titulo!==null&&<h3>{titulo}</h3>}
    {loading&&<p role="status">Consultando capturas…</p>}
    {(error||meter.failed)&&<p role="alert">No se pudo consultar {error?'el archivo del suministro':'la cámara'}. <button type="button" className="gestion-action" onClick={()=>{retry(n=>n+1);meter.retry();}}>Reintentar</button></p>}
    {!loading&&!error&&!meter.failed&&!photos.length&&<p>{textoVacio}</p>}
    <ul className="gestion-capturas">{photos.map(p=><li key={p.src}><Foto src={p.src} alt={`Medidor de ${account}: ${p.label}`} /><time dateTime={p.at}>{date.format(new Date(p.at))}</time><small>{p.label}</small></li>)}</ul>
  </section>;
}

/** Galería en diálogo: se abre desde una fila de lecturas y se cierra con Escape, botón o clic fuera. */
export function CapturasDialog({account,onClose}:{account:string;onClose:()=>void}) {
  const closer=useRef<HTMLButtonElement>(null);
  useEffect(()=>{closer.current?.focus({preventScroll:true});},[]);
  useEffect(()=>{const esc=(event:KeyboardEvent)=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();onClose();}};document.addEventListener('keydown',esc,true);return ()=>document.removeEventListener('keydown',esc,true);},[onClose]);
  return <div className="gestion-dialog-backdrop" onClick={event=>{if(event.target===event.currentTarget)onClose();}}>
    <section className="gestion-dialog" role="dialog" aria-modal="true" aria-labelledby="gestion-dialog-title">
      <header className="gestion-dialog-head">
        <div>
          <h2 id="gestion-dialog-title">Capturas del medidor</h2>
          <p className="gestion-dialog-account mono">{account}</p>
        </div>
        <button ref={closer} type="button" className="gestion-button" onClick={onClose}>Cerrar</button>
      </header>
      <div className="gestion-dialog-body"><Galeria account={account} titulo={null} /></div>
    </section>
  </div>;
}

export function CapturasCliente({cuentas}:{cuentas:string[]}) {
  const [draft,setDraft]=useState(''),[account,setAccount]=useState('');
  return <details className="gestion-captura-panel" open><summary>Capturas por cliente</summary>
    <form className="gestion-toolbar" onSubmit={e=>{e.preventDefault();setAccount(draft.trim().toUpperCase());}}><label>Número de cliente<input list="capturas-cuentas" value={draft} onChange={e=>{setDraft(e.target.value.toUpperCase());setAccount('');}} placeholder="WX-000001" required pattern="WX-[0-9]{6}" /></label>
    <datalist id="capturas-cuentas">{[...new Set([cuentaConTelemetria,...cuentas])].map(a=><option key={a} value={a}/>)}</datalist><button type="submit" className="gestion-button">Ver capturas</button></form>
    {account&&<Galeria key={account} account={account}/>}
  </details>;
}
