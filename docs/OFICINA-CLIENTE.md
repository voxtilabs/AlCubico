# Oficina virtual del cliente

El cliente autenticado consulta `/api/client-office`. La cuenta se toma de su sesión de Supabase, nunca de un parámetro del navegador. La respuesta contiene datos del suministro, boletas/facturas, casos con folio y estado, lecturas y referencias a fotos. No consulta conversaciones ni notas internas. La bandeja permanece separada para Operaciones.

PDF y fotografías no se sirven desde `dist/`. Las rutas `/api/client-office/bills/:uuid/pdf` y `/api/client-office/photos/:uuid` verifican la cuenta en la misma consulta que obtiene el archivo, no se cachean y devuelven 404 para un objeto de otra cuenta. Se admiten PDF, JPEG y PNG de hasta 5 MiB por archivo. En la base, `client_bills` contiene el período, total facturado, importe del servicio del período, estado de pago y PDF original. `client_meter_photos` contiene la imagen y su fecha; si está asociada a una lectura, una clave foránea compuesta exige coincidencia de cuenta. Un estado de pago ausente es `unknown`, no `unpaid`; un PDF enviado por WhatsApp no acredita un pago. No hay una pasarela de pagos ni sincronización con la oficina virtual de una sanitaria.

## Cuando la cámara no responde

El medidor piloto (`WX-000001`) muestra en «Fotos del medidor» las capturas validadas del servicio de telemetría. Si ese servicio no responde, la oficina muestra en su lugar las fotos guardadas en `client_meter_photos` para la cuenta, precedidas por un aviso que lo dice. La consulta a la cámara se repite cada 45 segundos: cuando el servicio se recupera, vuelven solas sus fotos. Los demás suministros siempre muestran su archivo de `client_meter_photos`.

El archivo del piloto se cargó el 2026-12-07 con las seis últimas capturas validadas que la oficina entregó el 2026-12-06 entre las 11:58 y las 12:01, tal como las entregó, sin lectura asociada y con la hora al minuto (la precisión con que la oficina las presentó). `tools/cargar_fotos_medidor.py` genera el SQL a partir de los archivos y su hora; aplicarlo es decisión humana.

## Muestra local

`fixtures/oficina/2026-11.pdf` es la factura impaga de ejemplo. La carpeta contiene también cinco documentos pagados y los datos exactos en `cuenta.json`. Son archivos sintéticos de AlCubico, no documentos emitidos por Aguas Andinas ni documentos válidos para pago o uso tributario. El gráfico debe usar `serviceAmountClp`, no las facturas acumuladas ni el total con deuda arrastrada. El PDF expresa el estado en el momento de su generación.

Generar otro juego reproducible en una carpeta nueva con `python3 -I tools/facturas_ejemplo.py --seed 154 --out /ruta/nueva`. El generador requiere ReportLab; no es dependencia del servidor.

En una base de pruebas con las tablas de `db/schema.sql`, aplicar `db/client-office.sql`. Para cargar exclusivamente las seis facturas generadas, canalizar `python3 -I tools/cargar_facturas_ejemplo.py fixtures/oficina` a `psql -X -v ON_ERROR_STOP=1`. La carga es optativa y transaccional: si ya existe la cuenta de ejemplo, falla en lugar de mezclar documentos con una cuenta existente. No hay importación de la boleta privada del usuario ni fotografías que aparenten ser evidencia real. Probar el acceso con un usuario cliente asignado a la cuenta ficticia creada; no reutilizar identidades de producción.

Al empaquetar el servidor, incluir `client-office.mts` al lado de `server.cts`. Para actualizar una instalación existente, aplicar primero el esquema aditivo, después desplegar juntos el servidor y el frontend. Prueba: `OFFICE_TEST_POSTGRES=1 node --test test/client-office.test.js` con Node 24 y la imagen Docker `postgres:16-alpine` ya disponible.
