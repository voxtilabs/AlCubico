# Solicitud web de llamada en ALcubico

El formulario envía `POST /demo-alcubico/api/contacto/llamada` al servicio Node de la máquina `.121`. El servidor recibe un teléfono chileno, un tema de la lista y la autorización de contacto, y conecta la solicitud con todo el sistema:

1. Pide a la API interna del omni (`/api/omni/web/case`, con su propio Bearer `OMNI_WEB_TOKEN`) un caso nuevo en la cuenta provisional «Contacto web (no verificado)» (`WX-900001`), una sola vez e idempotente por solicitud. Esa cuenta no lleva lecturas, boletas ni identidad, y nunca se adjunta a un suministro existente.
2. Envía la llamada al mismo agente de Voxia que usa WhatsApp (`VOXIA_API_URL`, `VOXIA_AGENT_ID`), con `lead_id` y `metadata` del caso web y `lead_context` marcado como dato, no instrucción.
3. Espera el `call_id` real sondeando el estado (el id de solicitud NO es el de la llamada). Solo con un `call_id` real responde «accepted».
4. Enlaza la llamada al caso con `/api/omni/web/bind` (insert-or-ignore; una llamada nunca se reasigna), con el mismo `SIP_VOXIA_TENANT`/`SIP_VOXIA_AGENT` que usa el importador de SIP, para que la transcripción llegue al caso y a la bandeja.

Si el omni no responde, la llamada se pide igual pero queda sin caso. Si Voxia ya recibió la solicitud (409) o el `call_id` no llega a tiempo, el navegador recibe «pending»: nunca se afirma una llamada sin confirmar.

Validación local sin marcado telefónico

```console
node --test test/contacto-callback.test.js test/omni-web-lead.test.js
```

## Instalación

1. Comprueba la API de Voxia antes de habilitar el formulario. El `GET /api/v1/agents/<agente>/calls/<id>` con Bearer debe responder sin marcar una llamada. El agente debe usar la MISMA troncal de salida que el importador (`SIP_VOXIA_TRUNK`); si la API de Voxia marca por otra troncal, la transcripción no entrará al caso.
2. Configura en el omni la variable `OMNI_WEB_TOKEN` (32 caracteres o más, distinta de `OMNI_VOXIA_TOKEN` y `OMNI_WHATSAPP_TOKEN`).
3. Instala `server.cjs` en `/opt/alcubico-callback` y `alcubico-callback.service` en `/etc/systemd/system`. En `/etc/alcubico-callback/settings.env` configura `VOXIA_API_URL`, `VOXIA_AGENT_ID` y `ALCUBICO_CALLBACK_ORIGIN` con el origen autorizado del sitio. Guarda la credencial del agente de Voxia en `/etc/alcubico-callback/voxia-bearer` y el `OMNI_WEB_TOKEN` en `/etc/alcubico-callback/omni-web-token`, legibles solo por root. Systemd las entrega con `LoadCredential`.
4. Incluye `alcubico-callback-limit.conf` en el contexto `http` de Nginx y `alcubico-callback-location.inc` en el servidor HTTPS de `al3.voxtilabs.cl`; para la landing de `alcubico.voxtilabs.cl` usa `alcubico-callback-location-landing.inc` (misma ruta del servicio, prefijo propio del dominio). Comprueba con `nginx -t`. El servicio Node escucha en `127.0.0.1:3102`. El formulario de la landing (`site/alcubico-landing/`) envía a `/api/contacto/llamada` con teléfono, tema, autorización e idempotencia, y solo anuncia la llamada cuando el servicio confirma el `call_id` real.
5. Genera la página desde la maqueta del repo con `node install-contact-form.cjs site/public/contacto.html nuevo-contacto.html`. Conserva una copia del original y coloca `nuevo-contacto.html` y `contacto-llamada.js` en el directorio que sirve la landing. El instalador se detiene si el formulario ya no es la maqueta esperada.
6. En producción, comprueba el HTML, el script, que el servidor rechaza una solicitud sin autorización y que una llamada aceptada queda enlazada al caso (`omni_voice_bindings`). Una prueba de marcado necesita un destino autorizado por su titular.

## Estado de la troncal (importante)

Voxia se redesplegó sin la troncal `al3-kamailio` (`tools/activar-llamadas.py` lo reporta como `sin_troncal`). Hasta que se recree, toda llamada —web o de WhatsApp— será rechazada por Voxia; el formulario responderá «not_scheduled» y el flujo de WhatsApp dirá «No pude llamarte ahora». El resto del circuito (caso, enlace, sondeo) queda probado con dobles.
