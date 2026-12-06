BEGIN;

CREATE UNIQUE INDEX IF NOT EXISTS template_cases_id_account_idx
    ON public.cases (case_id, account_id);

CREATE TABLE IF NOT EXISTS public.template_attempts (
    attempt_id        UUID        PRIMARY KEY,
    case_id           TEXT        NOT NULL,
    account_id        TEXT        NOT NULL,
    kind              TEXT        NOT NULL CHECK (kind IN ('boleta_mensual', 'requerimiento_llamada')),
    reference         TEXT        CHECK (reference ~ '^([0-9]{1,8}|(BOL|REQ)-[0-9]{1,12})$'),
    attempted_at      TIMESTAMPTZ NOT NULL CHECK (isfinite(attempted_at)),
    outcome           TEXT        NOT NULL CHECK (outcome IN ('unknown', 'accepted', 'rejected')),
    outcome_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    zernio_account_id TEXT        NOT NULL CHECK (zernio_account_id ~ '^[a-zA-Z0-9_-]{1,128}$'),
    message_key       TEXT        CHECK (message_key ~ '^[0-9a-f]{64}$'),
    CHECK ((outcome = 'accepted') = (message_key IS NOT NULL)),
    CONSTRAINT template_attempts_zernio_message_key UNIQUE (zernio_account_id, message_key),
    FOREIGN KEY (case_id, account_id) REFERENCES public.cases (case_id, account_id)
        ON UPDATE RESTRICT ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS template_attempts_case_idx
    ON public.template_attempts (case_id, account_id, attempted_at DESC, attempt_id);

-- An event can arrive before the sender persists its attempt. Keep only the
-- deduplication and delivery facts; never store the webhook body.
CREATE TABLE IF NOT EXISTS public.template_zernio_events (
    zernio_account_id TEXT        NOT NULL CHECK (zernio_account_id ~ '^[a-zA-Z0-9_-]{1,128}$'),
    event_key         TEXT        NOT NULL CHECK (event_key ~ '^[0-9a-f]{64}$'),
    message_key       TEXT        NOT NULL CHECK (message_key ~ '^[0-9a-f]{64}$'),
    status            TEXT        NOT NULL CHECK (status IN ('held', 'sent', 'failed', 'delivered', 'read')),
    status_at         TIMESTAMPTZ NOT NULL CHECK (isfinite(status_at)),
    received_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (zernio_account_id, event_key)
);

CREATE INDEX IF NOT EXISTS template_zernio_events_message_idx
    ON public.template_zernio_events (zernio_account_id, message_key);

COMMIT;
