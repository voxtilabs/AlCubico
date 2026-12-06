# Solicitud web de llamada en ALcubico

El formulario envía `POST /demo-alcubico/api/contacto/llamada` al servicio Node de la máquina `.121`. El servidor recibe un teléfono chileno, un tema de la lista y la autorización de contacto. Traduce el tema a texto fijo y envía la solicitud al agente configurado en la instancia local de Voxia2. El navegador recibe únicamente el estado y la referencia. El identificador de solicitud se reutiliza en reintentos con los mismos datos.

Validación local sin marcado telefónico

```console
node --test test/contacto-callback.test.js
```

## Instalación

1. Comprueba la API de Voxia2 local antes de habilitar el formulario. El `GET /api/v1/agents/<agente>` con Bearer debe responder sin marcar una llamada. El agente debe tener permiso para usar su propia troncal de salida y límites de llamadas configurados.
2. Instala `server.cjs` en `/opt/alcubico-callback` y `alcubico-callback.service` en `/etc/systemd/system`. En `/etc/alcubico-callback/settings.env` configura `VOXIA_CALLBACK_AGENT_ID` y `VOXIA_CALLBACK_ORIGIN` con un origen local autorizado, que puede ser el proxy privado de Voxia2. Guarda la credencial del agente aparte en `/etc/alcubico-callback/voxia-bearer`, legible solo por root. Systemd la entrega al servicio mediante `LoadCredential`.
3. Incluye `alcubico-callback-limit.conf` en el contexto `http` de Nginx y `alcubico-callback-location.inc` en el servidor HTTPS de `al3.voxtilabs.cl`. Comprueba la configuración con `nginx -t`. El servicio Node escucha en `127.0.0.1:3102`.
4. Genera la página desde la maqueta actual con `node install-contact-form.cjs contacto-original.html nuevo-contacto.html`. Conserva una copia del original y coloca `nuevo-contacto.html` como `contacto.html` y `contacto-llamada.js` en el mismo directorio que sirve la landing. El instalador se detiene si el formulario ya no es la maqueta esperada.
5. En producción, comprueba el HTML, el script y que el servidor rechaza una solicitud sin autorización. Verifica una solicitud aceptada contra el doble del proveedor durante la prueba local. Una prueba de marcado necesita un destino autorizado por su titular.
