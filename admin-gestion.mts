import type { IncomingMessage, ServerResponse } from 'node:http';
type Query = (sql:string)=>Promise<string>;
export function makeGestion(query:Query, send:(r:ServerResponse,n:number,v:unknown)=>void) {
  return async (req:IncomingMessage,res:ServerResponse,area:string,role:string)=>{
    if(role!=='admin')return send(res,403,{error:'Acceso no permitido'});
    if(req.method!=='GET')return send(res,405,{error:'Método no permitido'});
    const params=new URL(req.url??'/', 'http://localhost').searchParams;
    const month=params.get('period');
    if(!month||!/^20[0-9]{2}-(0[1-9]|1[0-2])$/.test(month))return send(res,400,{error:'Período inválido'});
    const start=`DATE '${month}-01'`, end=`(${start}+INTERVAL '1 month')`;
    const sql=area==='cobranza' ? `SELECT coalesce(json_agg(x ORDER BY x."dueDate",x.folio),'[]') FROM (
      SELECT a.account_id AS "accountId",a.address,b.kind,b.folio,b.period,b.due_date AS "dueDate",b.total_clp AS "totalClp",b.service_amount_clp AS "serviceClp",b.payment_status AS "paymentStatus",
      (b.payment_status='unpaid' AND b.due_date < (now() AT TIME ZONE 'America/Santiago')::date) AS overdue
      FROM public.client_bills b JOIN public.accounts a ON a.account_id=b.account_id WHERE b.period=${start}
    )x` : `SELECT coalesce(json_agg(x ORDER BY x."takenAt" DESC,x."readingId"),'[]') FROM (
      SELECT a.account_id AS "accountId",a.address,a.meter,r.reading_id AS "readingId",r.taken_at AS "takenAt",r.legible,
        CASE WHEN r.legible THEN r.value END AS value,
        CASE WHEN r.legible AND prev.legible AND r.value>=prev.value AND r.unit=prev.unit THEN r.value-prev.value END AS "deltaM3",
        CASE WHEN NOT r.legible THEN 'ilegible' WHEN NOT coalesce(prev.legible,false) THEN 'sin_base' WHEN r.value<prev.value THEN 'retroceso' WHEN r.unit<>prev.unit THEN 'unidad' ELSE 'comparable' END AS result,
        (SELECT count(*) FROM public.client_meter_photos p WHERE p.account_id=a.account_id AND p.reading_id=r.reading_id) AS photos
      FROM public.readings r JOIN public.accounts a ON a.account_id=r.account_id
      LEFT JOIN LATERAL (SELECT value,legible,unit FROM public.readings p WHERE p.account_id=r.account_id AND p.taken_at<r.taken_at ORDER BY p.taken_at DESC,p.reading_id DESC LIMIT 1)prev ON true
      WHERE r.taken_at>=(${start}::timestamp AT TIME ZONE 'America/Santiago') AND r.taken_at<(${end}::timestamp AT TIME ZONE 'America/Santiago')
    )x`;
    try {send(res,200,{period:month,rows:JSON.parse(await query(sql))});}
    catch{send(res,503,{error:'No se pudo consultar el período'});}
  };
}
