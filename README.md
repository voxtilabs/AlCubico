# AlCubico

AlCubico: lecturas de agua con evidencia y atención trazable. **Demo con datos sintéticos** (sin datos reales de personas).

## Qué es

AlCubico es un demo de facturación de agua potable donde el caso de uso, la evidencia
y la atención al cliente comparten **un mismo identificador de caso**:

1. El medidor se lee y se valida la lectura humana (avance, retroceso, cero).
2. Si la evidencia (foto del medidor) es **ilegible**, el cargo queda **bloqueado** hasta
   nueva lectura válida (regla demo: `ilegible → no se cobra`).
3. El cliente puede reclamar por **WhatsApp o por llamada SIP**; ambos canales
   crean/actualizan el **mismo caso** con trazabilidad (eventos con canal y actor).

## Stack y estructura

- TypeScript nativo de Node 24; contratos y tipos explícitos en `lib/*.ts`.
- Node 24 ejecuta el backend `.ts` de forma nativa; `tsc --noEmit` aplica `strict` y `pnpm test` corre los tests unitarios JS.
- `package.json`/`pnpm-lock.yaml` fijan React, Vite e iconos para la interfaz, y TypeScript para el backend. El bundle se sirve estático por nginx; no agrega dependencias de servidor en producción.
- `lib/`: dominio, canales Zernio/SIP, bandeja, identidad OTP, BI y agente de WhatsApp con Vercel AI SDK y LiteLLM. El alias temporal por defecto es `deepseek`; `crearAgente({ baseUrl, modelo, apiKey })` permite cambiarlo sin modificar el flujo de conversación.
- `site/`: bandeja de AlCubico construida con React + TypeScript + Vite, mobile-first; el build es estático.
- `contracts/`: OpenAPI y tools del agente; `docs/INFRAESTRUCTURA.md`: topología.

## Infraestructura

Ver [`docs/INFRAESTRUCTURA.md`](docs/INFRAESTRUCTURA.md) para el diagrama completo.
El staging de la VPS está en `https://al3.voxtilabs.cl/waterx/`; vhost y Certbot están activos. El DNS público aún es inconsistente: algunos resolvers llevan a Vercel (404).

## Comandos

Requiere Node 24 y pnpm fijado en `package.json`.

```bash
pnpm install --frozen-lockfile
pnpm typecheck         # TypeScript strict, sin emitir archivos
pnpm test              # tests unitarios de Node
pnpm build             # compila la UI React con Vite a dist/
node tools/pack.js     # calcula SHA-256 del artefacto Vite
node scripts/smoke.cjs # verifica integridad y entrada React
```

## Demo local con PostgreSQL real

Preview end-to-end en un solo origen (UI y API juntos, raíz `/`, sin `/waterx/`)
con persistencia real en una base PostgreSQL **aislada de demo** (contenedor
`alcubico-demo-db`, red `none`, sin puertos expuestos, volumen propio; ver
`db/demodb.md`).

```bash
pnpm build             # bundle en raíz (base '/')
pnpm demo              # levanta la base demo si no está y sirve http://127.0.0.1:5173/
```

- Portales por hash: `#/cliente` (proyección limitada: sin notas internas) y
  `#/admin` (bandeja completa). Reclamos, respuestas y solicitudes de relectura
  se guardan en PostgreSQL y **sobreviven recargas** y reinicios del contenedor.
- `server.cjs` arranca `server.cts` nativamente con Node 24. SQL vía `psql` en
  proceso hijo sin shell, valores como literales escapados o por stdin; errores
  de SQL explícitos (500), sin fallback silencioso.
- `pnpm db:reset` recrea la base demo desde cero (borra el volumen de demo).

## Pipeline (Jenkins)

El repo técnico `voxtilabs/WaterX` usa el multibranch Jenkins `waterx`, que sondea `main` y `feat/*` cada cinco minutos. Cada rama ejecuta typecheck estricto, tests, build Vite, empaquetado, smoke y archiva el artefacto. **Solo `main` publica staging** en `https://al3.voxtilabs.cl/waterx/`. La bandeja muestra casos sintéticos; Zernio y SIP aún están simulados en la UI.

## Notas

- Código original del proyecto. Sin código privado de terceros ni licencias ajenas.
- Sin secretos: no hay claves, tokens ni credenciales en este repositorio.
- Los números de WhatsApp/SIP de los fixtures son sintéticos.
- El mockup es estático: los botones de WhatsApp/SIP **no realizan llamadas reales**.
  Abrir un canal es una acción demo registrada como evento del caso.
