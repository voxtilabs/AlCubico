# Piloto WhatsApp de WaterX

Proceso aislado, apagado por defecto; no usa el servidor web de WaterX, la base de negocio ni sus credenciales. Requiere Node 24 y las dependencias ya instaladas del repositorio para `lib/agente.ts`. No instala nada y no crea suscripciones.

## Antes de encender

1. En una cuenta de prueba de Zernio, verifica en la bandeja que el hilo corresponde al chat **individual** con el remitente de prueba (no un grupo). Obtén su `conversation.id` / `message.conversationId`, no el número de teléfono ni el identificador de Meta. Si no puedes corroborar que el hilo es directo, no actives el puente. El webhook no documenta un discriminador de grupos y el endpoint de envío también puede enviar a grupos.
2. Configura una suscripción de prueba que entregue solo `message.received` y filtre `accountIds` a esa cuenta (y `profileIds` si corresponde). Publícala únicamente a través de una entrada HTTPS dedicada que reenvíe solo `POST /webhooks/zernio/whatsapp` al loopback y preserve los bytes y las cabeceras `X-Zernio-*`. No compartas credenciales con producción y no habilites registros de cuerpos o cabeceras en el proxy.
3. Inyecta las variables en el proceso (claves desde tu gestor de secretos, no en el repo, terminal compartida ni argumentos de comandos). Usa los alias de LiteLLM de DeepSeek y `glm-zai-flash` y sin herramientas configuradas en el proxy.

| Variable | Valor esperado |
| --- | --- |
| `WHATSAPP_BRIDGE_ENABLED` | `1`; cualquier otro valor no abre el puerto. |
| `WHATSAPP_BRIDGE_PORT` | Opcional, `8787` por defecto; escucha en `127.0.0.1`. |
| `WHATSAPP_TEST_SENDER` | Un único remitente de prueba, en E.164 con `+`. |
| `WHATSAPP_TEST_CONVERSATION_ID` | ID de Zernio del chat individual verificado en el paso 1. |
| `WHATSAPP_ZERNIO_ACCOUNT_ID` | ID de la cuenta WhatsApp de prueba en Zernio. |
| `WHATSAPP_ZERNIO_WEBHOOK_SECRET` | Secreto de la suscripción de prueba para HMAC. |
| `WHATSAPP_ZERNIO_API_KEY` | Clave para enviar por Inbox, restringida a la prueba. |
| `WHATSAPP_LITELLM_BASE_URL` | Base OpenAI-compatible de LiteLLM (normalmente termina en `/v1`); HTTPS o HTTP solo por IP de loopback. |
| `WHATSAPP_LITELLM_API_KEY` | Clave autorizada para el alias de texto y `glm-zai-flash`. |
| `WHATSAPP_LITELLM_MODEL` | Alias de DeepSeek verificado por el operador. |
| `WHATSAPP_REDIS_SOCKET` o `WHATSAPP_REDIS_URL` | Configurar solo una. Preferir socket Unix privado. Si se usa `redis://`, conectar por loopback o túnel verificado, nunca por la Internet abierta. Este backend no admite `rediss://`. Usar una instancia dedicada con persistencia AOF y sin eviction. No registrar la URL. |

```sh
node /home/lino/WaterX/integrations/whatsapp/bridge.cjs
node --test /home/lino/WaterX/test/whatsapp-live.test.js
```

## Comportamiento

- Verifica HMAC-SHA256 del cuerpo crudo, cuenta, dirección, remitente, chat individual y antigüedad del mensaje antes de encolar. No procesa ecos salientes. Responde 2xx **después** de confirmar el alta en Redis; un fallo de la cola no se disfraza de recepción exitosa.
- Los mensajes nuevos del mismo chat se agrupan al pasar 4 segundos sin actividad, hasta un máximo de 15 segundos desde el primer mensaje. La espera para agrupar es independiente de lo que tarde una transcripción. El worker interpreta texto y adjuntos en orden y prepara una única respuesta en texto libre, sin acceso a operaciones de negocio. Un fallo de extracción no autoriza inventar el contenido.
- Los reintentos del proveedor se deduplican. Se usa la misma llave de idempotencia al enviar un lote; un fallo de confirmación de envío se reporta sin reintentar a ciegas. No registrar contenido, URL firmada, números, identificadores o llaves.
- El webhook de WhatsApp incluye una URL autenticada **de Zernio** para el adjunto, no un enlace público de Meta. La consulta del recurso por mensaje/posición requiere `accountId` y `format=json`; la URL de resolución no es un archivo. La disponibilidad del medio en WhatsApp es temporal. Una nota de voz puede venir como `audio/ogg; codecs=opus` sin texto y sin el flag `voice`.
- La cola temporal contiene contenido de conversaciones: no compartir su acceso con otros servicios. Fin de ventana, lease, caducidad y envío confirmado son conceptos distintos; un `204` del webhook no garantiza entrega al teléfono. La clave de inbox por sí sola no registra un webhook.

Contratos públicos: [OpenAPI de Zernio](https://zernio.com/openapi.json) (`message.received` y `POST /v1/inbox/conversations/{conversationId}/messages`), [firma y entregas](https://docs.zernio.com/webhooks.md) y [grupos](https://docs.zernio.com/platforms/whatsapp/groups.md). Las pruebas usan fixtures sintéticos firmados y transportes falsos para ambos proveedores; no necesitan una cuenta ni envían mensajes.

Las notas de voz se transcriben localmente con Whisper. Cuando un lote contiene audio, la respuesta se genera con `glm-zai-flash` usando la transcripción y el texto del mismo lote, con fallback de proveedor desactivado. El audio crudo no se envía a GLM. Sin audio, se conserva el modelo de texto configurado.
