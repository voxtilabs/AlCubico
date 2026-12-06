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

-- case_events no tiene clave única: la idempotencia se garantiza con una
-- guarda por (caso, fecha), no con ON CONFLICT.
INSERT INTO case_events (case_id, at, channel, actor, kind, note)
SELECT v.case_id, v.at::timestamptz, v.channel, v.actor, v.kind, v.note
FROM (VALUES
    ('C-202612-000001', '2026-12-02T11:00:00Z', 'internal', 'system',  'system',  'Lectura automática propuesta: 128 m³. Evidencia con reflejo sobre el último dígito. Cargo detenido hasta revisión.'),
    ('C-202612-000001', '2026-12-02T11:01:00Z', 'whatsapp', 'customer','case_opened', 'Hola, no entiendo la lectura de este mes. La foto que me sale está borrosa.'),
    ('C-202612-000001', '2026-12-02T11:05:00Z', 'sip',      'agent',   'note',    'Se confirma ilegible y se bloquea el cargo. Relectura agendada para el 9 de diciembre.'),
    ('C-202612-000004', '2026-12-01T09:11:00Z', 'internal', 'system',  'system',  'Lectura validada con evidencia. Consumo mayor que en el ciclo anterior.'),
    ('C-202612-000004', '2026-12-01T09:18:00Z', 'sip',      'agent',   'message', 'Se explicó que el salto está marcado para inspección. No se emitió una conclusión de fuga.'),
    ('C-202612-000006', '2026-11-28T15:02:00Z', 'web',      'customer','case_opened', '¿Qué significa la lectura del mes?'),
    ('C-202612-000006', '2026-11-28T15:40:00Z', 'internal', 'system',  'system',  'Respuesta enviada con índices, período y vínculo a evidencia.'),
    ('C-202612-000008', '2026-12-05T12:30:00Z', 'whatsapp', 'customer','case_opened', 'La ventana del medidor refleja la luz y no se alcanza a ver el número.')
) AS v(case_id, at, channel, actor, kind, note)
WHERE NOT EXISTS (SELECT 1 FROM case_events e WHERE e.case_id = v.case_id AND e.at = v.at::timestamptz);

-- Historia sintética adicional (2026-12-06): más casos con línea de tiempo para
-- la bandeja y el panel «Casos y llamadas», y la historia conectada de un pedido
-- de llamada por WhatsApp con su transcripción. Idempotente y determinista; no
-- toca cuentas de fixtures ni de la semilla de gestión (WX-880201..WX-880212).

INSERT INTO cases (case_id, account_id, subject, subject_key, status, billing_blocked, opened_at) VALUES
    ('C-202610-000002', 'WX-000002', 'Consulta de boleta',    'consulta de boleta',    'resolved',    FALSE, '2026-10-05T14:20:00Z'),
    ('C-202611-000002', 'WX-000002', 'Cambio de titular',     'cambio de titular',     'resolved',    FALSE, '2026-11-08T10:15:00Z'),
    ('C-202610-000009', 'WX-000009', 'Duda sobre cargo fijo', 'duda sobre cargo fijo', 'resolved',    FALSE, '2026-10-12T16:40:00Z'),
    ('C-202612-000011', 'WX-000009', 'Solicitud de llamada',  'solicitud de llamada',  'in_progress', FALSE, '2026-12-05T18:32:00Z'),
    ('C-202611-000014', 'WX-000014', 'Boleta impaga',         'boleta impaga',         'resolved',    FALSE, '2026-11-19T09:05:00Z'),
    ('C-202612-000014', 'WX-000014', 'Cambio de pagador',     'cambio de pagador',     'in_progress', FALSE, '2026-12-03T11:45:00Z'),
    ('C-202611-000021', 'WX-000021', 'Fuga reportada',        'fuga reportada',        'resolved',    FALSE, '2026-11-02T08:30:00Z'),
    ('C-202612-000021', 'WX-000021', 'Reclamo de cobro',      'reclamo de cobro',      'open',        FALSE, '2026-12-06T09:10:00Z')
ON CONFLICT (case_id) DO NOTHING;

INSERT INTO case_events (case_id, at, channel, actor, kind, note)
SELECT v.case_id, v.at::timestamptz, v.channel, v.actor, v.kind, v.note
FROM (VALUES
    ('C-202610-000002', '2026-10-05T14:20:00Z', 'web',      'customer', 'case_opened', '¿Por qué la boleta de octubre trae un cargo distinto al de siempre?'),
    ('C-202610-000002', '2026-10-05T15:02:00Z', 'sip',      'agent',    'message',    'Se explicó el ajuste del cargo fijo y se envió el desglose del período.'),
    ('C-202610-000002', '2026-10-06T09:00:00Z', 'internal', 'system',   'system',     'Caso cerrado tras la confirmación del titular.'),
    ('C-202611-000002', '2026-11-08T10:15:00Z', 'whatsapp', 'customer', 'case_opened', 'Vendo la casa y necesito cambiar el titular de la cuenta.'),
    ('C-202611-000002', '2026-11-10T11:30:00Z', 'sip',      'agent',    'note',       'Recibido el formulario y el certificado. Titularidad transferida sin corte de servicio.'),
    ('C-202611-000002', '2026-11-10T11:31:00Z', 'internal', 'system',   'system',     'Titular actualizado. Caso resuelto.'),
    ('C-202610-000009', '2026-10-12T16:40:00Z', 'whatsapp', 'customer', 'case_opened', '¿El cargo fijo se cobra aunque no haya consumo?'),
    ('C-202610-000009', '2026-10-12T17:05:00Z', 'sip',      'agent',    'message',    'Se explicó que el cargo fijo es mensual e independiente del consumo medido.'),
    ('C-202612-000011', '2026-12-05T18:32:00Z', 'whatsapp', 'customer', 'case_opened', 'Me pueden llamar? Prefiero hablar por teléfono.'),
    ('C-202612-000011', '2026-12-05T18:33:00Z', 'internal', 'system',   'system',     'Llamada saliente solicitada por WhatsApp y aceptada por la central de voz.'),
    ('C-202612-000011', '2026-12-05T18:41:00Z', 'sip',      'agent',    'note',       'Llamada saliente completada. Transcripción disponible en el caso.'),
    ('C-202611-000014', '2026-11-19T09:05:00Z', 'web',      'customer', 'case_opened', 'Mi boleta de octubre figura impaga pero ya la pagué.'),
    ('C-202611-000014', '2026-11-19T12:20:00Z', 'sip',      'agent',    'note',       'Verificado el pago con el comprobante enviado. Estado corregido a pagada.'),
    ('C-202612-000014', '2026-12-03T11:45:00Z', 'whatsapp', 'customer', 'case_opened', 'Necesito que las boletas las pague mi empleador. ¿Cómo se hace?'),
    ('C-202612-000014', '2026-12-03T12:10:00Z', 'sip',      'agent',    'message',    'Se inició el cambio de pagador por renglón. Falta el respaldo del convenio.'),
    ('C-202611-000021', '2026-11-02T08:30:00Z', 'whatsapp', 'customer', 'case_opened', 'Hay agua saliendo en la unión del medidor.'),
    ('C-202611-000021', '2026-11-04T10:00:00Z', 'sip',      'agent',    'message',    'La inspección confirmó una fuga después del medidor. Se coordinó la reparación con el cliente.'),
    ('C-202611-000021', '2026-11-12T09:00:00Z', 'internal', 'system',   'system',     'Reparación verificada. Lectura posterior sin consumo anómalo.'),
    ('C-202612-000021', '2026-12-06T09:10:00Z', 'whatsapp', 'customer', 'case_opened', 'Mi boleta de diciembre casi duplica la del mes pasado y no cambié nada.'),
    ('C-202612-000021', '2026-12-06T09:12:00Z', 'internal', 'system',   'system',     'Reclamo recibido. Comparación de lecturas en revisión.')
) AS v(case_id, at, channel, actor, kind, note)
WHERE NOT EXISTS (SELECT 1 FROM case_events e WHERE e.case_id = v.case_id AND e.at = v.at::timestamptz);

-- Historia conectada del pedido de llamada: solo si la base ya tiene los
-- esquemas de omni y SIP (la demo con el servicio omni activo); en bases sin
-- ellos este bloque no hace nada.
DO $$
BEGIN
  IF to_regclass('public.omni_wa_bindings') IS NOT NULL THEN
    INSERT INTO public.omni_wa_bindings (account_id, case_id, zernio_account, zernio_chat, active)
    VALUES ('WX-000009', 'C-202612-000011', 'zernio-demo', 'chat-demo-wx000009', TRUE)
    ON CONFLICT (zernio_account, zernio_chat) DO NOTHING;
  END IF;
  IF to_regclass('public.omni_wa_messages') IS NOT NULL THEN
    INSERT INTO public.omni_wa_messages (case_id, account_id, source_account, source_chat, source_message, actor, occurred_at, body) VALUES
      ('C-202612-000011', 'WX-000009', 'zernio-demo', 'chat-demo-wx000009', 'demo-w1', 'customer', '2026-12-05T18:32:00Z', 'Me pueden llamar? Prefiero hablar por teléfono.'),
      ('C-202612-000011', 'WX-000009', 'zernio-demo', 'chat-demo-wx000009', 'demo-w2', 'agent', '2026-12-05T18:33:00Z', 'Te llamamos ahora desde AlCubico al número terminado en 5678.')
    ON CONFLICT (source_account, source_chat, source_message) DO NOTHING;
  END IF;
  IF to_regclass('public.omni_voice_bindings') IS NOT NULL THEN
    INSERT INTO public.omni_voice_bindings (source_tenant, source_agent, source_call, case_id, account_id, verified_at)
    VALUES ('tenant-demo', 'agent-demo', 'call-demo-0001', 'C-202612-000011', 'WX-000009', '2026-12-05T18:36:00Z')
    ON CONFLICT (source_tenant, source_call) DO NOTHING;
  END IF;
  IF to_regclass('public.sip_case_calls') IS NOT NULL THEN
    INSERT INTO public.sip_case_calls (case_id, account_id, source_tenant, source_agent, source_call, occurred_at, transcript)
    VALUES ('C-202612-000011', 'WX-000009', 'tenant-demo', 'agent-demo', 'call-demo-0001', '2026-12-05T18:35:00Z',
      '[{"speaker":"customer","text":"Hola, te escribí porque quería que me llamaran para revisar la boleta de diciembre.","offsetSeconds":0},{"speaker":"agent","text":"Hola, gracias por esperar. Reviso tu cuenta ahora mismo.","offsetSeconds":4},{"speaker":"agent","text":"La lectura de diciembre quedó registrada en 520 metros cúbicos, igual que el mes anterior, así que el consumo no cambió.","offsetSeconds":9},{"speaker":"customer","text":"Entonces, ¿por qué la boleta sube?","offsetSeconds":15},{"speaker":"agent","text":"El aumento viene del ajuste del cargo fijo de la tarifa, no del consumo. Te envío el desglose por la oficina del cliente.","offsetSeconds":19}]'::jsonb)
    ON CONFLICT (source_tenant, source_call) DO NOTHING;
  END IF;
END $$;
