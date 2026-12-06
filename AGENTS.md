# Instrucciones para agentes

Guía mínima para agentes de bajo costo trabajando en AlCubico (repo técnico WaterX).

## Reglas duras

1. **No secretos**: nada de claves, tokens ni credenciales en archivos, logs o commits.
2. **No workflows de GitHub** ni CI externo: el pipeline es `Jenkinsfile` (main, `H/5`).
3. **Runtime sin dependencias externas**. Usa Node 24 nativo para `.ts`; no añadas frameworks ni paquetes de runtime. Las únicas devDependencies permitidas son TypeScript y tipos de Node fijados por `pnpm-lock.yaml`.
4. **No copiar código privado** ni con licencias no autorizadas. Código original del proyecto.
5. **No deploy**: el pipeline termina en artefacto archivado. Desplegar es decisión explícita humana.
6. **No commits ni push** salvo petición explícita del humano.

## Contexto del repo

- `docs/CONTRATO.md`: contrato de datos + reglas V1-V5. **Léelo antes de tocar `lib/` o `fixtures/`.**
- `fixtures/index.json`: datos 100% sintéticos + casos esperados de validación.
- `site/`: bandeja React + TypeScript + Vite, mobile-first; datos sintéticos y canales Zernio/SIP simulados en UI.
- `lib/*.ts`: dominio de AlCubico; TypeScript estricto y ejecutado nativamente con Node 24. La API CommonJS se mantiene durante la migración.
- `Jenkinsfile`: Jenkins multibranch (Setup → Typecheck+Tests → Package → Archive+smoke; Publish Staging solo en main).

## Tareas comunes

- Correr verificación completa con Node 24: `pnpm typecheck && pnpm test`.
- Build y smoke de frontend: `pnpm build && node tools/pack.js && node scripts/smoke.cjs`.
- Cambios en reglas: actualizar `lib/validate.ts`, los casos en `fixtures/index.json`
  (`validationTests`), y sumar tests en `test/`. Mantener `docs/CONTRATO.md` sincronizado.
- Cambios en el mockup: mantener accesible (labels, roles, contraste, skip-link, `lang="es"`)
  y mobile-first. No agregar frameworks ni CDN.

## Definición de listo

- `node --test` verde.
- `node scripts/smoke.cjs` verde.
- Sin TODO sin resolver en lo tocado.
- Reporte: archivos tocados + comandos ejecutados.
