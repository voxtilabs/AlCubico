# WaterX — Contrato de datos y fixtures

**Estado:** contrato v1 del esqueleto. Todo el contenido es **sintético**; no representa
personas ni cuentas reales.

## Entidades

### `account` (cuenta)

```json
{
  "accountId": "WX-000001",
  "name": "Nombre Sintético Uno",
  "serviceAddress": "Calle Falsa 123",
  "whatsapp": "+580000000001",
  "sip": "1001",
  "tariff": "residencial"
}
```

- `accountId`: `WX-` + 6 dígitos, único.
- `whatsapp`: E.164 sintético (rango `+58 000 000 000`).
- `sip`: extensiones internas sintéticas (`1001`-`1099`).

### `reading` (lectura de medidor)

```json
{
  "readingId": "R-202612-000001",
  "accountId": "WX-000001",
  "takenAt": "2026-12-01T10:00:00.000Z",
  "value": 1250,
  "unit": "m3",
  "evidence": { "type": "photo", "legible": true, "hash": "deadbeef" },
  "source": "meter_reader"
}
```

Reglas (implementadas en `lib/validate.ts`, probadas en `test/`):

| # | Regla | Resultado |
|---|-------|-----------|
| V1 | `value` entero `>= 0` | inválido en otro caso |
| V2 | `value >= previous.value` (avance) | `retroceso` inválido si menor |
| V3 | `value === 0` permitido solo como **primera** lectura de la cuenta (medidor nuevo); cero posterior a lectura `> 0` es inválido | `cero_posterior` |
| V4 | evidencia `legible: false` → lectura **no cobrable** (`billingBlocked: true`), no `invalid` | bloqueo de cargo |
| V5 | avance mayor a `maxJump` (default 1000 m³) marca `suspicious: true` (aviso, no error) | sospechosa |

- `readingId`: `R-` + `YYYYMM` + 6 dígitos.

### `case_` (caso de reclamo / atención)

```json
{
  "caseId": "C-202612-000001",
  "accountId": "WX-000001",
  "subject": "Lectura ilegible",
  "status": "open",
  "billingBlocked": true,
  "events": [
    { "at": "2026-12-02T11:00:00.000Z", "channel": "whatsapp", "actor": "customer", "kind": "case_opened", "note": "La foto del medidor no se ve" }
  ]
}
```

- **Un caso por cuenta/tema**: WhatsApp y SIP operan sobre el **mismo** `caseId`
  (regla del producto: canal ≠ caso).
- `channel`: `whatsapp` | `sip` | `web` | `internal`.
- `billingBlocked`: el cargo queda bloqueado mientras el caso asociado esté abierto
  por lectura ilegible (V4) y no exista lectura legible posterior.

## Eventos de canal (trazabilidad)

Cada interacción agrega un evento al caso, con canal y actor. El mockup solo
** registra el evento en memoria** (demo); no envía mensajes ni hace llamadas.

## Fixtures

`fixtures/` contiene 3 cuentas, 7 lecturas (válidas, retroceso, cero válido e
inválido, ilegible, sospechosa) y 3 casos.

- `fixtures/index.json`: entidades sintéticas + bloque `validationTests` con la
  entrada/salida esperada de las reglas V1-V5 (lo consume `test/contract.test.js`).

## Claves de localización

Los `data-*` del mockup (`data-account`, `data-reading`, `data-case`) coinciden con
los `accountId`/`readingId`/`caseId` de los fixtures para poder atar el demo visual
al contrato.
