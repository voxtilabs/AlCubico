BEGIN;

-- Same paired case key used by the SIP importer.
CREATE UNIQUE INDEX IF NOT EXISTS sip_cases_id_account_idx
    ON public.cases (case_id, account_id);

CREATE TABLE IF NOT EXISTS public.omni_wa_bindings (
    account_id     TEXT    NOT NULL,
    case_id        TEXT    NOT NULL,
    zernio_account TEXT    NOT NULL CHECK (octet_length(zernio_account) BETWEEN 1 AND 256),
    zernio_chat    TEXT    NOT NULL CHECK (octet_length(zernio_chat) BETWEEN 1 AND 256),
    active         BOOLEAN NOT NULL DEFAULT FALSE,
    PRIMARY KEY (zernio_account, zernio_chat),
    UNIQUE (zernio_account, zernio_chat, case_id, account_id),
    CONSTRAINT omni_wa_bindings_case_fk FOREIGN KEY (case_id, account_id)
        REFERENCES public.cases (case_id, account_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS omni_wa_bindings_case_idx
    ON public.omni_wa_bindings (case_id, account_id);

CREATE TABLE IF NOT EXISTS public.omni_wa_messages (
    case_id        TEXT        NOT NULL,
    account_id     TEXT        NOT NULL,
    source_account TEXT        NOT NULL,
    source_chat    TEXT        NOT NULL,
    source_message TEXT        NOT NULL CHECK (octet_length(source_message) BETWEEN 1 AND 256),
    actor          TEXT        NOT NULL CHECK (actor IN ('customer', 'agent')),
    occurred_at    TIMESTAMPTZ NOT NULL CHECK (isfinite(occurred_at)),
    body           TEXT        NOT NULL,
    PRIMARY KEY (source_account, source_chat, source_message),
    -- A chat with stored messages cannot be moved to another case/account.
    CONSTRAINT omni_wa_messages_binding_fk FOREIGN KEY (source_account, source_chat, case_id, account_id)
        REFERENCES public.omni_wa_bindings (zernio_account, zernio_chat, case_id, account_id)
        ON UPDATE RESTRICT ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS omni_wa_messages_case_idx
    ON public.omni_wa_messages (case_id, account_id, occurred_at, source_account, source_chat, source_message);

-- Provisioned explicitly by an operator, including for verified calls still in progress.
CREATE TABLE IF NOT EXISTS public.omni_voice_bindings (
    source_tenant TEXT        NOT NULL CHECK (octet_length(source_tenant) BETWEEN 1 AND 256),
    source_agent  TEXT        NOT NULL CHECK (octet_length(source_agent) BETWEEN 1 AND 256),
    source_call   TEXT        NOT NULL CHECK (octet_length(source_call) BETWEEN 1 AND 256),
    case_id       TEXT        NOT NULL,
    account_id    TEXT        NOT NULL,
    verified_at   TIMESTAMPTZ NOT NULL CHECK (isfinite(verified_at)),
    PRIMARY KEY (source_tenant, source_call),
    CONSTRAINT omni_voice_bindings_case_fk FOREIGN KEY (case_id, account_id)
        REFERENCES public.cases (case_id, account_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS omni_voice_bindings_case_idx
    ON public.omni_voice_bindings (case_id, account_id);

COMMIT;
