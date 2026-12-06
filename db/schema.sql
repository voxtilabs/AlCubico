-- AlCubico demo local — esquema PostgreSQL 16 (aislado, datos sintéticos).
-- Idempotente. Sin secretos: credenciales por variables de entorno en runtime.
--
-- Tablas espejo del contrato docs/CONTRATO.md:
--   accounts   ~ account   (cuentas sintéticas)
--   readings   ~ reading   (lecturas de medidor, reglas V1-V5 validadas fuera)
--   cases      ~ case_     (casos de reclamo/atención)
--   case_events~ events[]  (eventos de canal con trazabilidad)

CREATE TABLE IF NOT EXISTS accounts (
    account_id  TEXT        PRIMARY KEY CHECK (account_id ~ '^WX-[0-9]{6}$'),
    name        TEXT        NOT NULL,
    address     TEXT        NOT NULL,
    meter       TEXT        NOT NULL,
    tariff      TEXT        NOT NULL DEFAULT 'residencial'
);

CREATE TABLE IF NOT EXISTS readings (
    reading_id  TEXT        PRIMARY KEY CHECK (reading_id ~ '^R-[0-9]{6}-[0-9]{6}$'),
    account_id  TEXT        NOT NULL REFERENCES accounts (account_id) ON DELETE CASCADE,
    taken_at    TIMESTAMPTZ NOT NULL,
    value       INTEGER     NOT NULL CHECK (value >= 0),   -- V1
    unit        TEXT        NOT NULL DEFAULT 'm3' CHECK (unit = 'm3'),
    legible     BOOLEAN     NOT NULL                       -- V4
);

CREATE INDEX IF NOT EXISTS readings_account_taken_idx
    ON readings (account_id, taken_at DESC);

CREATE TABLE IF NOT EXISTS cases (
    case_id         TEXT        PRIMARY KEY CHECK (case_id ~ '^C-[0-9]{6}-[0-9]{6}$'),
    account_id      TEXT        NOT NULL REFERENCES accounts (account_id) ON DELETE CASCADE,
    subject         TEXT        NOT NULL,
    -- Un caso vigente por (cuenta, tema normalizado): unicidad en la app demo.
    subject_key     TEXT        NOT NULL,
    status          TEXT        NOT NULL DEFAULT 'open'
                    CHECK (status IN ('open', 'in_progress', 'resolved')),
    billing_blocked BOOLEAN     NOT NULL DEFAULT FALSE,
    opened_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT cases_unique_subject UNIQUE (account_id, subject_key)
);

-- Notas internas del operador: NUNCA se envían al portal del cliente
-- (la proyección /api/accounts/:id/case filtra channel='internal').
CREATE TABLE IF NOT EXISTS case_events (
    id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    case_id     TEXT        NOT NULL REFERENCES cases (case_id) ON DELETE CASCADE,
    at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    channel     TEXT        NOT NULL
                CHECK (channel IN ('whatsapp', 'sip', 'web', 'internal')),
    actor       TEXT        NOT NULL
                CHECK (actor IN ('customer', 'agent', 'system')),
    kind        TEXT        NOT NULL
                CHECK (kind IN ('case_opened', 'message', 'system', 'note')),
    note        TEXT        NOT NULL CHECK (char_length(note) <= 1000),
    CONSTRAINT no_double_space CHECK (note = trim(note))
);

CREATE INDEX IF NOT EXISTS case_events_case_idx
    ON case_events (case_id, at, id);
