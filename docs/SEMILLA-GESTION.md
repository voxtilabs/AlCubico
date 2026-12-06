# Semilla de gestión (demo)

`tools/poblar-gestion-demo.cjs` genera SQL idempotente para poblar los paneles de
administración de suministros (Control de lecturas y Cobranza, `/api/admin/gestion/*`)
y la oficina virtual con **datos 100% sintéticos**: 12 suministros nuevos, lecturas y
documentos en varios meses con estados distintos, y algunos casos con folio.

Es un **generador**: nunca se conecta a una base ni aplica nada. Aplicar el SQL es
decisión humana (psql), en la base demo local o en una base de pruebas.

```bash
node tools/poblar-gestion-demo.cjs         # dry run: resumen, sin SQL
node tools/poblar-gestion-demo.cjs --sql   # SQL completo por stdout
```

Aplicación manual a la base demo local (con `db/schema.sql` y `db/client-office.sql`
ya aplicadas; `pnpm db:start` lo hace):

```bash
node tools/poblar-gestion-demo.cjs --sql \
  | docker exec -i alcubico-demo-db psql -X -v ON_ERROR_STOP=1 -U alcubico -d alcubico
```

## Espacio exclusivo y colisiones

La semilla vive **solo** en `WX-880201..WX-880212` (cuentas, `R-<YYYYMM>-8802xx`
para lecturas, `C-<YYYYMM>-8802xx` para casos, folios `DEMO-AL3[B]-<MM>-8802xx`).
Todo lo sembrado lleva marca visible de muestra: nombres `Suministro Demo Gestión …`,
medidores `SEM-8802xx`, direcciones con `Demo`, folios con prefijo `DEMO-` y asuntos
de caso terminados en `(muestra demo)`. No toca ni pisa ningún espacio ajeno:

- `WX-000001` (fixtures/index.json) y `WX-000002/000009/000014/000021` (db/seed.sql),
- `WX-854859` (fixtures/oficina, con sus seis documentos),
- las 12 cuentas `WX-890101..WX-890112` ya existentes.

Contra colisiones es **conservador por diseño**:

- El SQL generado **solo contiene INSERT** (nunca UPDATE ni DELETE de filas
  preexistentes) con `ON CONFLICT DO NOTHING`.
- Antes de insertar, un bloque `DO` verifica la **marca de procedencia**: si alguna
  fila preexistente pisa un id de la semilla y no coincide *exactamente* con el
  contenido que la semilla esperaba (nombre, dirección, medidor y tarifa de la
  cuenta; valores de lectura; importes y estado del documento; asunto y tema del
  caso), el SQL **aborta con error (fail closed)** y la transacción no modifica
  nada. Re-aplicar después de editar a mano una fila del espacio propio falla en
  lugar de sobrescribir: para volver a sembrar, restaurar la fila o reiniciar la
  base (`pnpm db:reset`).

## Contenido y estados

12 suministros con medidor `SEM-8802xx`, tarifas `residencial` (boleta), `comercial`
y `Servicio colectivo` (factura), lecturas mensuales de 2026-06 a 2026-12 y
documentos por mes emitible. Estados cubiertos:

| Panel | Estados presentes |
|---|---|
| Control de lecturas | `comparable`, `sin_base` (primera lectura o posterior a una ilegible), `ilegible`, `retroceso` |
| Cobranza | `paid`, `unpaid` (vencida y no vencida), `unknown` (pago por confirmar) |

El estado `unidad` no es generable: `readings.unit` está restringido a `m3` en el
esquema. Meses ilegibles no emiten documento (regla demo V4: ilegible → no se
cobra) y dejan el mes siguiente sin base de comparación. Un mes retrocedido no
emite documento; el siguiente factura contra la lectura retrocedida, igual que
calcula la diferencia el panel.

Hay tres casos (reclamos) con folio — el folio del caso es su `case_id`, y el
asunto puede citar el folio de un documento (p. ej. `C-202610-880212`, "Consulta
por el documento DEMO-AL3-09-880212 (muestra demo)"):

- `C-202611-880203` — lectura ilegible, abierto, cargo bloqueado.
- `C-202612-880209` — relectura por foto ilegible, en progreso, cargo bloqueado.
- `C-202610-880212` — consulta de documento, resuelto.

Los casos se crean **sin ningún evento**: la semilla no inserta filas en
`case_events`, ni de WhatsApp ni de voz ni web/internas, porque en el producto
las conversaciones solo pueden ser reales (la primera interacción real del canal
correspondiente adjunta los eventos). Tampoco crea usuarios de acceso ni
contraseñas — las cuentas de `accounts` no otorgan sesión alguna — ni inserta en
`omni_wa_bindings`, `sip_case_calls` ni tablas de identidad.

## Fechas e importes

- **Determinista**: fecha de referencia fija `2026-12-06`; el SQL generado no usa
  `now()` y dos corridas emiten exactamente el mismo archivo.
- Importe de cada documento: `1260 + volumen × 1387` CLP (cargo fijo 1260; agua
  potable 617, recolección 458 y tratamiento 312 por m³, los mismos valores por m³
  de `fixtures/oficina`), con `service_amount_clp = total_clp`. El volumen es la
  diferencia contra la lectura anterior legible — la misma que muestra el panel de
  Control de lecturas, así los importes cuadran con las lecturas sembradas.
- Vencimiento: día 20 del mes siguiente al período. La columna `pdf` queda NULL
  (sin archivos); la oficina virtual muestra el documento sin PDF adjunto.
- "Vencida" la calcula el panel contra `now()` en tiempo de consulta: con la
  referencia 2026-12-06 hay impagas vencidas (períodos 2026-09 y 2026-10) e impagas
  no vencidas; con el paso del tiempo una impaga puede volverse vencida sin que
  cambie la semilla.

## Idempotencia y repetición

- Cuentas, lecturas, documentos y casos: `ON CONFLICT DO NOTHING` (con
  verificación previa de que ningún caso ajeno comparta `(account_id, subject_key)`).
- Sin eventos que deduplicar: la semilla no inserta `case_events`.
- Todo dentro de una única transacción: si algo falla, no queda media semilla.

## Pruebas

```bash
node --test test/gestion-seed.test.js                         # unitarias + dry run
GESTION_SEED_POSTGRES=1 node --test test/gestion-seed.test.js # + E2E en PostgreSQL efímero
```

La E2E levanta un contenedor `postgres:16-alpine` efímero y desechable (red
`none`, datos en `--tmpfs`, se borra al terminar: no toca `alcubico-demo-db` ni
ninguna base compartida), aplica esquema + semilla existente, aplica la semilla
de gestión **dos veces** (idempotencia verificada con PostgreSQL real), verifica
estados e importes consultando la base, comprueba que las cuentas ajenas quedan
intactas (incluida una `WX-890101` preexistente) y que una cuenta ajena dentro
del espacio propio hace abortar el SQL sin modificar nada.

## Límites

- Demo solamente: **no aplicar en producción** (el generador no aplica nada por sí
  solo; la aplicación es manual y decisión humana, y nunca sobre bases compartidas).
- Sin clientes reales: nombres, direcciones, medidores, folios y asuntos son
  sintéticos y marcados (`Suministro Demo Gestión …`, `SEM-8802xx`, `DEMO-…`,
  `(muestra demo)`).
- Sin contraseñas ni usuarios de acceso; sin conversaciones ficticias de ningún
  canal: ningún `case_event`.
