BEGIN;

CREATE TABLE IF NOT EXISTS public.client_bills (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id text NOT NULL REFERENCES public.accounts(account_id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('boleta','factura')),
  folio text NOT NULL CHECK (length(trim(folio)) BETWEEN 1 AND 80),
  period date NOT NULL CHECK (extract(day FROM period) = 1),
  due_date date NOT NULL,
  service_amount_clp bigint CHECK (service_amount_clp BETWEEN 0 AND 999999999999),
  total_clp bigint NOT NULL CHECK (total_clp BETWEEN 0 AND 999999999999),
  payment_status text NOT NULL DEFAULT 'unknown' CHECK (payment_status IN ('paid','unpaid','unknown')),
  pdf bytea CHECK (octet_length(pdf) BETWEEN 5 AND 5242880 AND substring(pdf FROM 1 FOR 5) = decode('255044462d','hex')),
  UNIQUE (account_id, kind, folio)
);
CREATE INDEX IF NOT EXISTS client_bills_account_period ON public.client_bills(account_id,period DESC);

CREATE UNIQUE INDEX IF NOT EXISTS readings_identity_account ON public.readings(reading_id,account_id);
CREATE TABLE IF NOT EXISTS public.client_meter_photos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id text NOT NULL REFERENCES public.accounts(account_id) ON DELETE RESTRICT,
  reading_id text,
  taken_at timestamptz NOT NULL CHECK (isfinite(taken_at)),
  mime text NOT NULL CHECK (mime IN ('image/jpeg','image/png')),
  picture bytea NOT NULL CHECK (octet_length(picture) BETWEEN 8 AND 5242880),
  FOREIGN KEY (reading_id,account_id) REFERENCES public.readings(reading_id,account_id) ON DELETE RESTRICT,
  CHECK ((mime='image/jpeg' AND substring(picture FROM 1 FOR 3)=decode('ffd8ff','hex')) OR
         (mime='image/png' AND substring(picture FROM 1 FOR 8)=decode('89504e470d0a1a0a','hex')))
);
CREATE INDEX IF NOT EXISTS client_meter_photos_account_time ON public.client_meter_photos(account_id,taken_at DESC);
COMMIT;
