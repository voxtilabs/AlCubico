import type { IncomingMessage, ServerResponse } from 'node:http';

export type BillingMonth = {
  period: string;
  documents: number;
  missingServiceAmounts: number;
  serviceClp: string | null;
};

export type AdminMetrics = {
  period: string;
  billing: BillingMonth[];
  documents: { total: number; paid: number; unpaid: number; unknown: number };
  cases: { total: number; open: number; inProgress: number; resolved: number };
  readings: { total: number; illegible: number; noBaseline: number; rollback: number; unitChange: number };
};

type Query = (sql: string) => Promise<string>;
type Send = (res: ServerResponse, status: number, body: unknown) => void;

export function makeMetricas(query: Query, send: Send) {
  return async (req: IncomingMessage, res: ServerResponse, role: string) => {
    if (role !== 'admin') return send(res, 403, { error: 'Acceso no permitido' });
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return send(res, 405, { error: 'Método no permitido' });
    }
    let periods: string[];
    try {
      periods = new URL(req.url ?? '/', 'http://localhost').searchParams.getAll('period');
    } catch {
      return send(res, 400, { error: 'Período inválido' });
    }
    const [period] = periods;
    if (periods.length !== 1 || period.length !== 7 || !/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
      return send(res, 400, { error: 'Período inválido' });
    }

    // Each source is aggregated separately, in the same database snapshot.
    const sql = `WITH bounds AS (
      SELECT DATE '${period}-01' AS month,
        DATE '${period}-01' - INTERVAL '5 months' AS first_month,
        DATE '${period}-01'::timestamp AT TIME ZONE 'America/Santiago' AS start_at,
        (DATE '${period}-01' + INTERVAL '1 month') AT TIME ZONE 'America/Santiago' AS end_at
    ), bill_counts AS (
      SELECT b.period, count(*) AS total,
        count(*) FILTER (WHERE b.service_amount_clp IS NULL) AS missing,
        CASE WHEN count(b.service_amount_clp) = count(*) THEN sum(b.service_amount_clp)::text END AS service_clp,
        count(*) FILTER (WHERE b.payment_status = 'paid') AS paid,
        count(*) FILTER (WHERE b.payment_status = 'unpaid') AS unpaid,
        count(*) FILTER (WHERE b.payment_status = 'unknown') AS unknown
      FROM public.client_bills b CROSS JOIN bounds p
      WHERE b.period BETWEEN p.first_month::date AND p.month
      GROUP BY b.period
    ), case_counts AS (
      SELECT count(*) AS total,
        count(*) FILTER (WHERE c.status = 'open') AS open,
        count(*) FILTER (WHERE c.status = 'in_progress') AS "inProgress",
        count(*) FILTER (WHERE c.status = 'resolved') AS resolved
      FROM public.cases c CROSS JOIN bounds p
      WHERE c.opened_at >= p.start_at AND c.opened_at < p.end_at
    ), reading_checks AS (
      SELECT CASE
        WHEN NOT r.legible THEN 'illegible'
        WHEN NOT coalesce(previous.legible, false) THEN 'noBaseline'
        WHEN r.value < previous.value THEN 'rollback'
        WHEN r.unit <> previous.unit THEN 'unitChange'
        ELSE 'comparable'
      END AS result
      FROM public.readings r CROSS JOIN bounds p
      LEFT JOIN LATERAL (
        SELECT value, legible, unit
        FROM public.readings
        WHERE account_id = r.account_id AND taken_at < r.taken_at
        ORDER BY taken_at DESC, reading_id DESC LIMIT 1
      ) previous ON true
      WHERE r.taken_at >= p.start_at AND r.taken_at < p.end_at
    ), reading_counts AS (
      SELECT count(*) AS total,
        count(*) FILTER (WHERE result = 'illegible') AS illegible,
        count(*) FILTER (WHERE result = 'noBaseline') AS "noBaseline",
        count(*) FILTER (WHERE result = 'rollback') AS rollback,
        count(*) FILTER (WHERE result = 'unitChange') AS "unitChange"
      FROM reading_checks
    )
    SELECT json_build_object(
      'period', to_char(p.month, 'YYYY-MM'),
      'billing', (
        SELECT json_agg(json_build_object(
          'period', CASE WHEN extract(year FROM m.month) < 0 THEN to_char(m.month, '"0000"-MM') ELSE to_char(m.month, 'YYYY-MM') END,
          'documents', coalesce(b.total, 0),
          'missingServiceAmounts', coalesce(b.missing, 0),
          'serviceClp', b.service_clp
        ) ORDER BY m.month)
        FROM generate_series(p.first_month, p.month::timestamp, INTERVAL '1 month') AS m(month)
        LEFT JOIN bill_counts b ON b.period = m.month::date
      ),
      'documents', json_build_object('total', coalesce(d.total, 0), 'paid', coalesce(d.paid, 0),
        'unpaid', coalesce(d.unpaid, 0), 'unknown', coalesce(d.unknown, 0)),
      'cases', (SELECT row_to_json(c) FROM case_counts c),
      'readings', (SELECT row_to_json(r) FROM reading_counts r)
    ) FROM bounds p LEFT JOIN bill_counts d ON d.period = p.month`;
    let data: AdminMetrics;
    try {
      data = JSON.parse(await query(sql));
    } catch {
      return send(res, 503, { error: 'No se pudieron consultar las métricas' });
    }
    return send(res, 200, data);
  };
}
