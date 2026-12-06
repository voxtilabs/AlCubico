# Base de datos demo de AlCubico (PostgreSQL local aislada)

Demo local con PostgreSQL **real** (contenedor Docker efímero/aislado, red interna
de Docker, sin puertos publicados al host) y persistencia de escrituras demo en
recargas de la UI.

## Contenido

- `db/schema.sql`: DDL idempotente (accounts, readings, cases, case_events).
- `db/seed.sql`: datos sintéticos espejo de `site/src/data.ts` (idempotente).
- `server.cjs`: API HTTP + estáticos del build, mismo origen raíz (`/`), sin `/waterx/`.
- `server.cjs` se conecta con `psql` por **proceso hijo sin shell** y **variables
  seguras** (nunca texto en línea de comandos): los valores pasan como variables
  de entorno del proceso hijo o por stdin del `psql` interactivo.

## Levantar la base demo

La base es un contenedor PostgreSQL 16 aislado: red interna sin puertos expuestos,
solo accesible vía `docker exec` (el servidor usa el mismo mecanismo). Nombre:
`alcubico-demo-db` (prefijo del proyecto `alcubico`-). Volumen con nombre
`alcubico-demo-pgdata` para persistencia entre recargas del contenedor.

```bash
docker run -d --name alcubico-demo-db \
  --network none \
  -e POSTGRES_PASSWORD="$(openssl rand -hex 32)" \
  -e POSTGRES_DB=alcubico \
  -e POSTGRES_USER=alcubico \
  -v alcubico-demo-pgdata:/var/lib/postgresql/data \
  postgres:16-alpine
```

Notas:
- `--network none`: sin red. `psql` entra por `docker exec` (stdin del proceso,
  no red). "No exponer servicios" se cumple: no hay socket TCP accesible desde
  el host.
- La contraseña es demo, sin valor sensible; vive solo en la configuración del
  contenedor de demo (no es un secreto de producción).
- Sin tocar bases existentes: es un contenedor nuevo, volumen nuevo, usuario
  nuevo, base nueva. cecilia-db-1, litellm-postgres, etc. quedan intactos.

## Servir la demo (UI + API, mismo origen)

```bash
pnpm build                                  # dist/ con base '/' (raíz)
node server.cjs                             # http://127.0.0.1:5173
```

El servidor sirve UI y API en el mismo origen `http://127.0.0.1:5173/` (raíz,
sin `/waterx/`):
- `/`            → `dist/index.html`
- `/assets/*`    → bundles Vite
- `/api/*`       → JSON (lee/escribe en PostgreSQL)
- Cualquier otra ruta → 404 explícito (no fallback silencioso).

## Proyecciones de la API

- `GET /api/health` — estado de la base (usado por el smoke de API).
- `GET /api/accounts/:id` — cuenta, lecturas y caso del cliente **proyectado**:
  sin notas internas (canal `internal`), sin datos de otras cuentas.
- `GET /api/cases` — casos completos para el portal admin (incluye internal).
- `POST /api/cases/:caseId/messages` — mensaje del cliente en su caso (web).
- `POST /api/cases/:caseId/reply` — respuesta del agente en su caso (web).
- POST "solicitud de relectura" → `POST /api/cases/:caseId/request-rereading`.
- Todo error de SQL se propaga como 500 con mensaje del error (sin fallback silencioso).
