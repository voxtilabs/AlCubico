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
- Node `--test` ejecuta tests `.js` y `.ts`; `tsc --noEmit` aplica `strict` antes del build.
- `package.json`/`pnpm-lock.yaml` fijan solo herramientas de desarrollo; producción sigue usando Node sin framework ni paquetes de runtime.
- `lib/`: dominio, canales Zernio/SIP, bandeja, identidad OTP, BI y agente Mistral.
- `site/`: mockup accesible mobile-first (todavía estático).
- `contracts/`: OpenAPI y tools del agente; `docs/INFRAESTRUCTURA.md`: topología.

## Infraestructura

Ver [`docs/INFRAESTRUCTURA.md`](docs/INFRAESTRUCTURA.md) para el diagrama completo.
El staging está configurado en `https://al3.voxtilabs.cl/waterx/`. El vhost y
Certbot están activos en la VPS; la propagación DNS es inconsistente y algunos
resolvers aún dirigen a Vercel (404).

## Comandos

Requiere Node 24 y pnpm fijado en `package.json`.

```bash
pnpm install --frozen-lockfile
pnpm typecheck         # TypeScript strict, sin emitir archivos
node --test            # suite JS + TS
node tools/pack.js     # empaqueta site/ y calcula SHA-256
node test/smoke.js     # verifica el artefacto
```

## Pipeline (Jenkins)

El repo técnico `voxtilabs/WaterX` usa el multibranch Jenkins `waterx`, que sondea `main` y `feat/*` cada cinco minutos. Cada rama ejecuta typecheck estricto, tests, empaquetado, smoke y archiva el artefacto. **Solo `main` publica staging** en `https://vox4u.voxtilabs.cl/waterx/`. El dominio nuevo `al3.voxtilabs.cl` está pendiente de apuntar a la VPS y configurar en nginx.

## Notas

- Código original del proyecto. Sin código privado de terceros ni licencias ajenas.
- Sin secretos: no hay claves, tokens ni credenciales en este repositorio.
- Los números de WhatsApp/SIP de los fixtures son sintéticos.
- El mockup es estático: los botones de WhatsApp/SIP **no realizan llamadas reales**.
  Abrir un canal es una acción demo registrada como evento del caso.
