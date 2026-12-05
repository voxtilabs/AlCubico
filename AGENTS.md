# Instrucciones para agentes

Guía mínima para agentes de bajo costo trabajando en WaterX.

## Reglas duras

1. **No secretos**: nada de claves, tokens ni credenciales en archivos, logs o commits.
2. **No workflows de GitHub** ni CI externo: el pipeline es `Jenkinsfile` (main, `H/5`).
3. **No depender de servicios** en runtime o tests: todo corre con `node --test`, cero
   dependencias npm. No instalar paquetes.
4. **No copiar código privado** ni con licencias no autorizadas. Código original del proyecto.
5. **No deploy**: el pipeline termina en artefacto archivado. Desplegar es decisión explícita humana.
6. **No commits ni push** salvo petición explícita del humano.

## Contexto del repo

- `docs/CONTRATO.md`: contrato de datos + reglas V1-V5. **Léelo antes de tocar `lib/` o `fixtures/`.**
- `fixtures/index.json`: datos 100% sintéticos + casos esperados de validación.
- `site/`: mockup HTML estático accesible (mobile-first). Los canales WhatsApp/SIP son demo.
- `lib/validate.js`: lógica pura de validación de lecturas.
- `Jenkinsfile`: pipeline declarativo (Validate → Package → Archive+smoke).

## Tareas comunes

- Correr pruebas: `node --test` (debe quedar en verde).
- Empaquetar y verificar: `node tools/pack.js && node test/smoke.js`.
- Cambios en reglas: actualizar `lib/validate.js`, los casos en `fixtures/index.json`
  (`validationTests`), y sumar tests en `test/`. Mantener `docs/CONTRATO.md` sincronizado.
- Cambios en el mockup: mantener accesible (labels, roles, contraste, skip-link, `lang="es"`)
  y mobile-first. No agregar frameworks ni CDN.

## Definición de listo

- `node --test` verde.
- `node test/smoke.js` verde.
- Sin TODO sin resolver en lo tocado.
- Reporte: archivos tocados + comandos ejecutados.
