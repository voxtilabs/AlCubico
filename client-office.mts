import type { IncomingMessage, ServerResponse } from 'node:http';

type Principal = { role: string; accountId: string | null };
type Services = { query: (sql: string) => Promise<string>; send: (response: ServerResponse, code: number, data: unknown) => void };
const asset = /^\/api\/client-office\/(bills|photos)\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(\/pdf)?$/;

function overview(id: string) {
  return `SELECT json_build_object(
    'account',json_build_object('accountId',a.account_id,'name',a.name,'meter',a.meter,'address',a.address,'tariff',a.tariff),
    'bills',coalesce((SELECT json_agg(json_build_object('id',b.id,'kind',b.kind,'folio',b.folio,
      'period',to_char(b.period,'YYYY-MM'),'dueDate',to_char(b.due_date,'YYYY-MM-DD'),'serviceAmountClp',b.service_amount_clp,
      'totalClp',b.total_clp,'paymentStatus',b.payment_status,'hasPdf',b.pdf IS NOT NULL) ORDER BY b.period DESC,b.due_date DESC,b.id)
      FROM public.client_bills b WHERE b.account_id=a.account_id),'[]'),
    'cases',coalesce((SELECT json_agg(json_build_object('caseId',c.case_id,'subject',c.subject,'status',c.status,
      'openedAt',c.opened_at) ORDER BY c.opened_at DESC,c.case_id) FROM public.cases c WHERE c.account_id=a.account_id),'[]'),
    'photos',coalesce((SELECT json_agg(json_build_object('id',p.id,'at',p.taken_at,'readingId',p.reading_id)
      ORDER BY p.taken_at DESC,p.id) FROM public.client_meter_photos p WHERE p.account_id=a.account_id),'[]'),
    'readings',coalesce((SELECT json_agg(json_build_object('readingId',r.reading_id,'takenAt',r.taken_at,'value',r.value,
      'unit',r.unit,'legible',r.legible) ORDER BY r.taken_at DESC,r.reading_id) FROM public.readings r WHERE r.account_id=a.account_id),'[]')
    )::text FROM public.accounts a WHERE a.account_id='${id}';`;
}

export function makeOffice({query,send}: Services) {
  return async (req: IncomingMessage,res: ServerResponse,path: string,principal: Principal) => {
    const adminPhoto = /^\/api\/admin\/capturas\/(WX-[0-9]{6})(?:\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}))?$/.exec(path);
    if (path.startsWith('/api/admin/capturas/') && (principal.role !== 'admin' || !adminPhoto)) return send(res,403,{error:'Acceso no permitido'});
    const account = adminPhoto?.[1] ?? principal.accountId;
    if ((!adminPhoto && principal.role !== 'client') || !account || !/^WX-[0-9]{6}$/.test(account)) return send(res,403,{error:'Acceso no permitido'});
    if (req.method !== 'GET') { res.setHeader('Allow','GET'); return send(res,405,{error:'Método no permitido'}); }
    const notFound = () => send(res,404,{error:'No encontrado'});
    try {
      if (adminPhoto && !adminPhoto[2]) {
        const raw = await query(`SELECT coalesce(json_agg(p ORDER BY p.at DESC,p.id),'[]') FROM (SELECT id,taken_at AS at FROM public.client_meter_photos WHERE account_id='${account}' ORDER BY taken_at DESC,id LIMIT 50)p`);
        return send(res,200,{photos:JSON.parse(raw)});
      }
      if (adminPhoto) path = '/api/client-office/photos/' + adminPhoto[2];
      if (path === '/api/client-office') {
        const data=(await query(overview(account))).trim();
        return data ? send(res,200,JSON.parse(data)) : notFound();
      }
      const m=asset.exec(path);
      if (!m || ((m[1]==='bills') !== (m[3]==='/pdf'))) return notFound();
      const pdf=m[1]==='bills';
      const sql=pdf ? `SELECT json_build_object('mime','application/pdf','bytes',encode(pdf,'base64')) FROM public.client_bills WHERE account_id='${account}' AND id='${m[2]}' AND pdf IS NOT NULL`
        : `SELECT json_build_object('mime',mime,'bytes',encode(picture,'base64')) FROM public.client_meter_photos WHERE account_id='${account}' AND id='${m[2]}'`;
      const result=(await query(sql)).trim();
      if (!result) return notFound();
      const {mime,bytes}=JSON.parse(result);
      if (!(pdf ? mime==='application/pdf' : ['image/jpeg','image/png'].includes(mime)) || typeof bytes!=='string') throw Error();
      const buffer=Buffer.from(bytes,'base64');
      if (!buffer.length || buffer.length>5*1024*1024) throw Error();
      res.writeHead(200,{'Content-Type':mime,'Content-Length':buffer.length,'Cache-Control':'private, no-store',
        'X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin','Content-Security-Policy':"default-src 'none'; sandbox",
        'Content-Disposition':pdf?`attachment; filename="documento-${m[2]}.pdf"`:'inline'});
      res.end(buffer);
    } catch { send(res,503,{error:'No se pudo consultar la oficina virtual'}); }
  };
}
