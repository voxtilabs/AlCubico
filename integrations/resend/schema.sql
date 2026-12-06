BEGIN;
CREATE UNIQUE INDEX IF NOT EXISTS client_email_cases_id_account_idx ON public.cases(case_id, account_id);
CREATE TABLE IF NOT EXISTS public.email_deliveries (
  email_id uuid PRIMARY KEY,
  case_id text NOT NULL,
  account_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('bill','request')),
  reference text CHECK (length(trim(reference)) BETWEEN 1 AND 80),
  accepted_at timestamptz NOT NULL CHECK (isfinite(accepted_at)),
  FOREIGN KEY (case_id, account_id) REFERENCES public.cases(case_id, account_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS email_deliveries_by_case ON public.email_deliveries(case_id,accepted_at DESC);
-- Provider callbacks may arrive before the producer records the accepted email ID.
CREATE TABLE IF NOT EXISTS public.email_delivery_receipts (
  event_id text PRIMARY KEY,
  email_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('sent','delayed','delivered','opened','bounced','failed','suppressed','complained')),
  occurred_at timestamptz NOT NULL CHECK (isfinite(occurred_at))
);
CREATE INDEX IF NOT EXISTS email_receipts_by_message ON public.email_delivery_receipts(email_id,occurred_at DESC);
COMMIT;
