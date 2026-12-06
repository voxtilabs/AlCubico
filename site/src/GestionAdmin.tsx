import {useCallback,useEffect,useRef,useState} from 'react';
import { AlertCircle } from 'lucide-react';
import './gestion-admin.css';
import { CapturasCliente, CapturasDialog } from './CapturasCliente';

type Reading={accountId:string; address:string;meter:string;readingId:string;takenAt:string;legible:boolean;value:number|null;deltaM3:number|null;result:'comparable'|'ilegible'|'sin_base'|'retroceso'|'unidad';photos:number};
type Bill={accountId:string;address:string;kind:'boleta'|'factura';folio:string;dueDate:string;totalClp:number;paymentStatus:'paid'|'unpaid'|'unknown';overdue:boolean};
type Row=Reading|Bill;
const clp=new Intl.NumberFormat('es-CL',{style:'currency',currency:'CLP'});
const time=new Intl.DateTimeFormat('es-CL',{dateStyle:'short',timeZone:'America/Santiago'});
const labels={comparable:'Comparable',ilegible:'Lectura ilegible',sin_base:'Sin base de comparación',retroceso:'Retroceso',unidad:'Cambio de unidad',paid:'Pagada',unpaid:'Impaga',unknown:'Pago por confirmar'};
function periodNow(){const parts=new Intl.DateTimeFormat('en',{year:'numeric',month:'2-digit',timeZone:'America/Santiago'}).formatToParts(new Date());return ['year','month'].map(k=>parts.find(p=>p.type===k)?.value).join('-');}
function status(r:Row){return 'folio' in r?(r.overdue?'Impaga vencida':labels[r.paymentStatus]):labels[r.result];}
function needsReview(row: Row) {
  return 'folio' in row ? row.overdue : row.result !== 'comparable';
}
function columns(r:Row){return 'folio' in r?[r.accountId,r.address,r.folio,r.dueDate,clp.format(r.totalClp),status(r)]:[r.accountId,r.meter,time.format(new Date(r.takenAt)),r.value===null?'Sin lectura':String(r.value),r.deltaM3===null?'No calculable':String(r.deltaM3),String(r.photos),status(r)];}
function csvCell(s:string){return '"'+(/^[\s]*[=+@-]/.test(s)?"'":'')+s.replaceAll('"','""')+'"';}
export function GestionAdmin({area}:{area:'lecturas'|'cobranza'}){
 const billing=area==='cobranza';const [period,setPeriod]=useState(periodNow);const [rows,setRows]=useState<Row[]>([]);const [state,setState]=useState('loading');const [filter,setFilter]=useState('all');const [q,setQ]=useState('');const [retry,setRetry]=useState(0);
 const [captura,setCaptura]=useState<string|null>(null);const opener=useRef<HTMLButtonElement|null>(null);
 const cerrarCaptura=useCallback(()=>{setCaptura(null);const b=opener.current;opener.current=null;if(b&&b.isConnected)b.focus({preventScroll:true});},[]);
 useEffect(()=>{const ac=new AbortController();setRows([]);setState('loading');if(!/^20\d\d-(0[1-9]|1[0-2])$/.test(period)){setState('invalid');return ()=>ac.abort();}
  fetch(`${import.meta.env.BASE_URL}api/admin/gestion/${area}?period=${period}`,{signal:ac.signal,cache:'no-store'}).then(async r=>{if(r.status===401)window.dispatchEvent(new Event('alcubico-session-expired'));if(!r.ok)throw Error();const d=await r.json();if(!Array.isArray(d.rows))throw Error();if(!ac.signal.aborted){setRows(d.rows);setState('ready');}}).catch(()=>{if(!ac.signal.aborted)setState('error');});return ()=>ac.abort();},[area,period,retry]);
 const actions=billing?[['all','Todos'],['unpaid','Impagas'],['overdue','Vencidas'],['paid','Pagadas'],['unknown','Por confirmar']]:[['all','Todas'],['review','Requieren revisión'],['comparable','Comparables']];
 const filtered=rows.filter(r=>{const match=filter==='all'||('folio' in r?(filter===r.paymentStatus||filter==='overdue'&&r.overdue):filter==='review'?r.result!=='comparable':r.result==='comparable');return match&&[r.accountId,r.address,'folio' in r?r.folio:r.meter].join(' ').toLocaleLowerCase('es-CL').includes(q.trim().toLocaleLowerCase('es-CL'));});
 const headers=billing?['Cuenta','Dirección','Folio','Vencimiento','Total documento','Estado']:['Cuenta','Medidor','Fecha','Lectura (m³)','Diferencia (m³)','Fotos','Control'];
 const displayHeaders=billing?headers:[...headers,'Capturas'];
 const dirty=filter!=='all'||q.trim()!=='';
 const priorityCount=rows.filter(needsReview).length;
 function descargar(){const body=[headers,...filtered.map(columns)].map(r=>r.map(csvCell).join(';')).join('\r\n');const url=URL.createObjectURL(new Blob(['﻿'+body],{type:'text/csv;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download=`alcubico-${area}-${period}.csv`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
 return <main className="gestion" id="gestion-main" tabIndex={-1}>
   <header className="gestion-hero gestion-boundary">
     <p className="gestion-eyebrow">Administración de suministros</p>
     <h1>{billing ? 'Cobranza' : 'Control de lecturas'}</h1>
     <p className="gestion-description">{billing ? 'Documentos emitidos, vencimientos y estado de pago por cuenta.' : 'Lecturas del período, comparación con la anterior y evidencia disponible.'}</p>
   </header>

   <div className="gestion-boundary gestion-content">
     {!billing && <CapturasCliente cuentas={Array.from(new Set(rows.map(r=>r.accountId))).sort()} />}
     <div className="gestion-toolbar" role="group" aria-label="Filtros del período">
       <label>Período
         <input
           type="month"
           value={period}
           onChange={event => setPeriod(event.target.value)}
           aria-invalid={state === 'invalid' || undefined}
           aria-describedby={state === 'invalid' ? 'gestion-period-feedback' : undefined}
         />
       </label>
       <label>Buscar
         <input type="search" placeholder={billing ? 'Cuenta, dirección o folio' : 'Cuenta, dirección o medidor'} value={q} onChange={event => setQ(event.target.value)} />
       </label>
       <label>Estado
         <select aria-label="Estado" value={filter} onChange={event => setFilter(event.target.value)}>
           {actions.map(([value, label]) => <option value={value} key={value}>{label}</option>)}
         </select>
       </label>
       <button type="button" className="gestion-button gestion-export" disabled={!filtered.length || state !== 'ready'} onClick={descargar}>
         Exportar selección (CSV)
       </button>
     </div>

     {state === 'error' ? <div className="gestion-feedback">
         <p role="alert"><AlertCircle size={18} aria-hidden="true" /> No se pudo cargar el período.</p>
         <button type="button" className="gestion-button" onClick={() => setRetry(current => current + 1)}>Reintentar</button>
       </div>
       : state === 'invalid' ? <p className="gestion-feedback" id="gestion-period-feedback">Selecciona un período válido.</p>
       : state !== 'ready' ? <p className="gestion-feedback" role="status">Consultando período…</p>
       : <>
           <div className="gestion-results">
             <p role="status">{filtered.length} de {rows.length} {billing ? 'documentos' : 'lecturas'}</p>
             {dirty ? <button type="button" className="gestion-action" onClick={()=>{setFilter('all');setQ('');}}>Limpiar filtros</button>
               : priorityCount>0 && <button type="button" className="gestion-action" onClick={()=>setFilter(billing?'overdue':'review')}>{billing?'Ver vencidas':'Revisar incidencias'} ({priorityCount})</button>}
           </div>
           {filtered.length > 0 ? <div className="gestion-scroll" tabIndex={0} role="region" aria-label="Registros del período">
             <table>
               <caption className="sr-only">{billing ? 'Cobranza' : 'Lecturas'} · {period}</caption>
               <thead><tr>{displayHeaders.map(header => <th scope="col" key={header}>{header}</th>)}</tr></thead>
               <tbody>
                 {filtered.map(row => <tr key={'folio' in row ? row.accountId + ':' + row.kind + ':' + row.folio : row.readingId}>
                   {columns(row).map((value, index) => index === 0
                     ? <th scope="row" key={index}>{value}</th>
                     : <td key={index} data-label={headers[index]} className={index === headers.length - 1 && needsReview(row) ? 'gestion-review' : undefined}>{value}</td>)}
                   {!billing && <td key="capturas" data-label="Capturas" className="gestion-captura-cell">
                     <button type="button" className="gestion-action" aria-label={`Ver capturas del medidor de ${row.accountId}`} onClick={event => {opener.current=event.currentTarget;setCaptura(row.accountId);}}>Capturas</button>
                   </td>}
                 </tr>)}
               </tbody>
             </table>
           </div> : <p className="gestion-empty">
             {rows.length ? 'No hay resultados para estos filtros.' : 'No hay registros para este período.'}
           </p>}
         </>}

     <p className="gestion-note">
       {billing ? 'El estado proviene del registro de cobranza. Un envío por WhatsApp o correo no acredita un pago.' : 'La diferencia compara dos lecturas legibles del mismo suministro. No equivale a un cargo aprobado.'}
     </p>
   </div>

   {!billing && captura && <CapturasDialog account={captura} onClose={cerrarCaptura} />}
 </main>;
}
