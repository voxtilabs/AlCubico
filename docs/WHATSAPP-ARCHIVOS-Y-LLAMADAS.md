# Archivos y llamadas por WhatsApp

El receptor (`integrations/zernio-ingress/receiver.py`) responde pedidos cortos con archivos del suministro vinculado, sin pasar por el modelo:

| El cliente escribe | Qué recibe | De dónde sale |
|---|---|---|
| «mándame la foto del medidor» | JPEG de la última captura | Foto registrada del suministro; para la cuenta piloto `WX-000001`, la última captura **validada** de la telemetría |
| «envíame la boleta» (opcionalmente «de noviembre») | PDF del documento | `client_bills.pdf`; si el mes pedido no existe, adjunta el más reciente y lo dice |
| «mándame el informe» | PDF resumen | Datos verificados de la cuenta |

Solo responde en un chat individual con vínculo activo a un caso. Sin vínculo pide el número de cliente y no comparte nada. Una negación («no me mandes la foto») o un pedido de llamada no se tratan como pedido de archivo. Zernio acepta el adjunto o el envío queda «sin confirmar»: aceptación no es entrega.

## Llamada saliente

Cuando el cliente pide que lo llamen («¿me puedes llamar?», «llámame»), `callback.py` pide la llamada a la API de agentes de Voxia al número desde el que escribió, espera el `call_id` real (no el id de la solicitud), vincula esa llamada al caso y recién entonces responde «Te llamamos ahora…». Un error de Voxia produce un mensaje honesto; una duda (tiempo de espera agotado) queda «sin confirmar» y nunca se vuelve a pedir la llamada. Al terminar, la transcripción entra al caso por `integrations/sip/sync.cjs`.

Requiere en el servicio del bot: `VOXIA_CALLBACK_ENABLED=1`, `VOXIA_API_URL`, `VOXIA_AGENT_ID`, `VOXIA_API_KEY`. Sin una de ellas el pedido sigue el camino normal del asistente. `tools/activar-llamadas.py` habilita la API de Voxia y emite la credencial; Voxia necesita una troncal de salida activa en la organización, sin eso no cambia nada.

## Estado verificado el 2026-12-06

- Boletas: las 71 de la demo tienen PDF con el estilo de la ficha (`tools/boleta_pdf.py`).
- Envío a WhatsApp: Zernio aceptó un PDF de boleta y un JPEG de telemetría enviados como prueba al chat del responsable. Los pedidos desde un chat vinculado y la llamada saliente **no** se probaron con tráfico real.
- Voxia quedó redesplegado esa madrugada sin la troncal `al3-kamailio`; mientras siga así no puede marcar.
