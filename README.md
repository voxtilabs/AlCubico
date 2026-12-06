# WaterX

WaterX: lecturas de agua con evidencia y atención trazable. **Demo con datos sintéticos** (sin datos reales de personas).

## Qué es

WaterX es un demo de facturación de agua potable donde el caso de uso, la evidencia
y la atención al cliente comparten **un mismo identificador de caso**:

1. El medidor se lee y se valida la lectura humana (avance, retroceso, cero).
2. Si la evidencia (foto del medidor) es **ilegible**, el cargo queda **bloqueado** hasta
   nueva lectura válida (regla demo: `ilegible → no se cobra`).
3. El cliente puede reclamar por **WhatsApp o por llamada SIP**; ambos canales
   crean/actualizan el **mismo caso** con trazabilidad (eventos con canal y actor).

## Estructura

```
docs/        Contrato de datos, fixtures sintéticos e infraestructura
site/        Mockup HTML accesible (mobile-first, estilos propios)
lib/         Lógica de validación de lecturas (usada por tests y contrato)
test/        Pruebas con node:test (sin dependencias externas)
Jenkinsfile  Pipeline declarativo (main, poll SCM H/5)
```

## Infraestructura

Ver [`docs/INFRAESTRUCTURA.md`](docs/INFRAESTRUCTURA.md) para el diagrama completo
(Jenkins multibranch en la VPS, nginx y staging en `http://vox4u.voxtilabs.cl/waterx/`).

## Comandos

```bash
node --test            # corre la suite de pruebas (Node >= 18, cero dependencias)
node test/smoke.js     # smoke del artefacto del sitio (usa dist/ si existe, site/ si no)
node tools/pack.js     # empaqueta site/ en dist/ y calcula SHA-256 (no deploya)
```

## Pipeline (Jenkins)

`Jenkinsfile` es declarativo, corre solo en `main` con sondeo SCM `H/5`:

1. **Validate**: `node --test`.
2. **Package**: `tools/pack.js` empaqueta el sitio en `dist/` con `SHA256SUMS`.
3. **Archive**: archiva el artefacto y el manifest, y ejecuta `test/smoke.js`
   contra el artefacto empaquetado.

**No hay deploy.** El pipeline termina en artefacto archivado; desplegar exige
decisión explícita fuera de este repositorio.

## Notas

- Código original del proyecto. Sin código privado de terceros ni licencias ajenas.
- Sin secretos: no hay claves, tokens ni credenciales en este repositorio.
- Los números de WhatsApp/SIP de los fixtures son sintéticos.
- El mockup es estático: los botones de WhatsApp/SIP **no realizan llamadas reales**.
  Abrir un canal es una acción demo registrada como evento del caso.
