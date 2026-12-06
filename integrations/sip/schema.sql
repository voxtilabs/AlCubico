BEGIN;

-- The paired FK enforces case ownership even on concurrent case updates.
CREATE UNIQUE INDEX IF NOT EXISTS sip_cases_id_account_idx
    ON public.cases (case_id, account_id);

CREATE TABLE IF NOT EXISTS public.sip_case_calls (
    case_id       TEXT        NOT NULL,
    account_id    TEXT        NOT NULL,
    source_tenant TEXT        NOT NULL CHECK (source_tenant <> ''),
    source_agent  TEXT        NOT NULL CHECK (source_agent <> ''),
    source_call   TEXT        NOT NULL CHECK (source_call <> ''),
    occurred_at   TIMESTAMPTZ NOT NULL,
    transcript    JSONB       NOT NULL CHECK (jsonb_typeof(transcript) = 'array' AND transcript <> '[]'::jsonb),
    CONSTRAINT sip_case_calls_case_fk FOREIGN KEY (case_id, account_id)
        REFERENCES public.cases (case_id, account_id) ON DELETE RESTRICT,
    PRIMARY KEY (source_tenant, source_call)
);

CREATE INDEX IF NOT EXISTS sip_case_calls_case_idx
    ON public.sip_case_calls (case_id, account_id, occurred_at);

COMMIT;
