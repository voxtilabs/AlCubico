-- AlCubico demo local — datos semilla sintéticos (espejo de site/src/data.ts).
-- Idempotente: ON CONFLICT no reescribe nada de lo ya existente.
-- Los eventos internal nunca se envían al portal del cliente (filtro en la API).

INSERT INTO accounts (account_id, name, address, meter, tariff) VALUES
    ('WX-000002', 'Nombre Sintético Dos', 'Calle Falsa 456', 'MED-0002', 'residencial'),
    ('WX-000009', 'Nombre Sintético Nueve', 'Pasaje Los Aromos 182', 'MED-0009', 'residencial'),
    ('WX-000014', 'Nombre Sintético Catorce', 'Av. Las Flores 910', 'MED-0014', 'residencial'),
    ('WX-000021', 'Nombre Sintético Veintiuno', 'Los Canelos 73', 'DOC-0021', 'residencial')
ON CONFLICT (account_id) DO NOTHING;

INSERT INTO readings (reading_id, account_id, taken_at, value, unit, legible) VALUES
    ('R-202611-000004', 'WX-000002', '2026-10-01T10:00:00Z', 112, 'm3', TRUE),
    ('R-202611-000005', 'WX-000002', '2026-11-01T10:00:00Z', 120, 'm3', TRUE),
    ('R-202612-000005', 'WX-000002', '2026-12-01T10:00:00Z',   0, 'm3', FALSE),
    ('R-202611-000007', 'WX-000009', '2026-10-01T09:00:00Z', 480, 'm3', TRUE),
    ('R-202612-000007', 'WX-000009', '2026-12-01T09:00:00Z', 520, 'm3', TRUE),
    ('R-202611-000010', 'WX-000014', '2026-11-01T11:00:00Z', 120, 'm3', TRUE),
    ('R-202612-000010', 'WX-000014', '2026-12-01T11:00:00Z', 128, 'm3', TRUE),
    ('R-202611-000014', 'WX-000021', '2026-11-01T12:00:00Z', 210, 'm3', TRUE),
    ('R-202612-000014', 'WX-000021', '2026-12-01T12:00:00Z',   0, 'm3', FALSE)
ON CONFLICT (reading_id) DO NOTHING;

INSERT INTO cases (case_id, account_id, subject, subject_key, status, billing_blocked, opened_at) VALUES
    ('C-202612-000001', 'WX-000002', 'Lectura ilegible',   'lectura ilegible',   'open',        TRUE,  '2026-12-02T11:00:00Z'),
    ('C-202612-000004', 'WX-000009', 'Consumo inusual',    'consumo inusual',    'in_progress', FALSE, '2026-12-01T09:11:00Z'),
    ('C-202612-000006', 'WX-000014', 'Consulta de lectura','consulta de lectura','resolved',    FALSE, '2026-11-28T15:02:00Z'),
    ('C-202612-000008', 'WX-000021', 'Revisar medidor',    'revisar medidor',    'in_progress', TRUE,  '2026-12-05T12:30:00Z')
ON CONFLICT (case_id) DO NOTHING;

INSERT INTO case_events (case_id, at, channel, actor, kind, note) VALUES
    ('C-202612-000001', '2026-12-02T11:00:00Z', 'internal', 'system',  'system',  'Lectura automática propuesta: 128 m³. Evidencia con reflejo sobre el último dígito. Cargo detenido hasta revisión.'),
    ('C-202612-000001', '2026-12-02T11:01:00Z', 'whatsapp', 'customer','case_opened', 'Hola, no entiendo la lectura de este mes. La foto que me sale está borrosa.'),
    ('C-202612-000001', '2026-12-02T11:05:00Z', 'sip',      'agent',   'note',    'Se confirma ilegible y se bloquea el cargo. Relectura agendada para el 9 de diciembre.'),
    ('C-202612-000004', '2026-12-01T09:11:00Z', 'internal', 'system',  'system',  'Lectura validada con evidencia. Consumo mayor que en el ciclo anterior.'),
    ('C-202612-000004', '2026-12-01T09:18:00Z', 'sip',      'agent',   'message', 'Se explicó que el salto está marcado para inspección. No se emitió una conclusión de fuga.'),
    ('C-202612-000006', '2026-11-28T15:02:00Z', 'web',      'customer','case_opened', '¿Qué significa la lectura del mes?'),
    ('C-202612-000006', '2026-11-28T15:40:00Z', 'internal', 'system',  'system',  'Respuesta enviada con índices, período y vínculo a evidencia.'),
    ('C-202612-000008', '2026-12-05T12:30:00Z', 'whatsapp', 'customer','case_opened', 'La ventana del medidor refleja la luz y no se alcanza a ver el número.')
ON CONFLICT DO NOTHING;
