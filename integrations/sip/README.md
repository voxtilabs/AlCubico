# Importador SIP de Voxia

CLI local de una sola llamada. No consulta la fuente hasta que el operador lo activa e indica el ID exacto de la llamada, el caso y la cuenta. No busca coincidencias por Caller ID, fecha ni contenido. No lee ni copia audio, no arranca un servicio y no modifica las tablas de Voxia.

## Preparacion

1. En la base PostgreSQL correcta, con `db/schema.sql` ya aplicado, ejecutar como propietario del esquema:

   ```sh
   psql -X -w -v ON_ERROR_STOP=1 -f integrations/sip/schema.sql
   ```

   La migracion es idempotente. Usar una identidad PostgreSQL dedicada para el CLI, sin `UPDATE` ni `DELETE`, ni lectura de transcriptos. Permisos para un rol ya creado (sustituir el nombre de la base):

   ```sql
   GRANT CONNECT, TEMPORARY ON DATABASE waterx TO sip_ingest;
   GRANT USAGE ON SCHEMA public TO sip_ingest;
   GRANT SELECT (case_id, account_id) ON public.cases TO sip_ingest;
   GRANT INSERT, SELECT (source_tenant, source_call) ON public.sip_case_calls TO sip_ingest;
   ```

2. Ejecutar con Node 24 y `psql` disponible en `PATH`. Configurar el destino por las variables libpq (`PGDATABASE` obligatorio, `PGHOST`, `PGUSER`, `PGPORT` segun el entorno). Usar autenticacion por socket o un `PGPASSFILE` restringido; no poner credenciales en argumentos ni en el repositorio. El CLI no acepta prompts de autenticacion.
3. Darle acceso de solo lectura a `/data/voxia.sqlite3` o indicar una copia consistente con `SIP_VOXIA_DB` (ruta absoluta). Con WAL, usar un montaje de solo lectura donde SQLite pueda leer los archivos auxiliares existentes, o una instantanea coherente obtenida con el mecanismo de respaldo de SQLite. No copiar solo el archivo principal de una base WAL activa. Ejecutar sin trazas del proceso y restringir el acceso y las politicas de auditoria a la base de destino: el transcripto es un dato privado de la bandeja.

## Vincular una llamada

Desde la raiz del repositorio, con PostgreSQL ya configurado y usando IDs que el operador haya verificado:

```sh
SIP_INGEST_ENABLED=1 \
SIP_VOXIA_TENANT='<tenant-id>' \
SIP_VOXIA_AGENT='<agent-id>' \
SIP_VOXIA_TRUNK=trunk-al3-kamailio \
node integrations/sip/ingest.cjs \
  --call-id '<voxia-call-id>' --case-id 'C-000001-000001' --account-id 'WX-000001'
```

- Solo se admite `completed` y `PJSIP/<trunk>-<hex>`, con tenant y agente exactos. Una fila de turno de otro tenant invalida la llamada. Se omiten roles distintos de `user` y `assistant` y turnos sin texto; si no queda ninguno, no se escribe nada.
- `calls.started`, `calls.ended` y `turns.created` son epoch en segundos SQLite `REAL`. `occurred_at` es el inicio y `offsetSeconds` se mide desde ese instante. `transcript` es un array de `{speaker, offsetSeconds, text}` en orden de `created, id`, con `user` como `customer` y `assistant` como `agent`.
- Lee los turnos por iterador en una sola instantanea SQLite. Rechaza (sin truncar) mas de 1.000 filas de turno, 16 KiB por texto o 512 KiB de JSON total. Solo escribe el transcripto validado y su metadata de vinculacion. La salida no incluye textos, IDs ni credenciales.
- PostgreSQL valida la pareja caso/cuenta con una FK compuesta. La clave `(source_tenant, source_call)` no incluye agente ni destino: repetir, cambiar de destino o volver a importar con otro agente no modifica la primera vinculacion. La FK bloquea borrar o cambiar la cuenta de un caso con llamadas vinculadas; una purga real es una operacion separada y privilegiada.
- Salida `0`: vinculada; `1`: rechazada (incluye repeticion) o escritura no confirmada; `2`: opt-in, uso o configuracion incorrectos. Si se pierde la confirmacion, comprobar la clave de origen con un acceso autorizado antes de decidir que hacer; reintentar no sobreescribe la fila.

## Lectura desde la bandeja

La integracion no modifica el servidor ni la interfaz. Para la vista interna, leer `public.sip_case_calls` por **ambos** `case_id` y `account_id` ya autorizados. No incluir transcriptos en la proyeccion publica del portal.

## Verificacion local

```sh
node --test test/sip-*.test.js
SIP_TEST_POSTGRES=1 node --test test/sip-*.test.js
```

La primera orden usa SQLite con fixtures sinteticos. La segunda agrega PostgreSQL 16 real en un contenedor temporal sin red ni puertos; requiere Docker y la imagen `postgres:16-alpine` disponible localmente. Ninguna prueba consulta Voxia ni una base existente.
