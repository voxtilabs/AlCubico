# AlCubico — Infraestructura

AlCubico es el nombre del producto; WaterX identifica el repositorio GitHub y el job técnico de Jenkins. Diagrama de infraestructura (Jenkins en la VPS, nginx, staging). El dominio nuevo `al3.voxtilabs.cl` está PENDIENTE de DNS hacia la VPS.

## Runtime y CI/CD

```mermaid
flowchart TB
  DEV["3 devs<br/>Bruno · Lino · Seba"] -->|push a feat/* y main| GH["GitHub<br/>voxtilabs/WaterX (público)<br/>Actions DESHABILITADO"]

  subgraph VPS["VPS 10.10.20.121 (Ubuntu 26.04, 18 CPU, 10 GB libres)"]
    JK["Jenkins 2.580.3<br/>:8080<br/>multibranch 'waterx'"]
    subgraph JOBS["Pipelines (Jenkinsfile desde SCM, poll H/5)"]
      CI["rama feat/*<br/>Validate → Package → Archive"]
      CD["rama main<br/>Validate → Package → Archive → Publish Staging"]
    end
    NG["nginx :80/:443<br/>server_name vox4u.voxtilabs.cl"]
    STG["/var/www/vox4u-public/waterx/<br/>index.html · styles.css · app.js<br/>SHA256SUMS · VERSION"]

    LITE["LiteLLM :4000"]
    QDR["Qdrant (MCP shared_memory)"]
  end

  GH -->|poll SCM H/5| JK
  JK --> CI
  JK --> CD
  CD -->|copia dist/ + VERSION| STG
  STG --- NG
  NG -->|HTTPS 200| PUB["https://vox4u.voxtilabs.cl/waterx/<br/>staging público actual"]
  GH -.->|dominio solicitado; DNS/vhost pendiente| NEW["al3.voxtilabs.cl"]

  DEV -.->|coordinación| QDR
  CI -.->|modelos de IA| LITE
```

## Flujo de un cambio

```mermaid
sequenceDiagram
  participant D as Dev
  participant G as GitHub (repo WaterX)
  participant J as Jenkins (job tecnico waterx, VPS)
  participant N as nginx (VPS)
  D->>G: git push feat/lino-backend
  J->>G: poll SCM H/5 detecta la rama
  J->>J: Validate (node --test 88) + Package + smoke
  Note over J: rama feat/* NO publica
  D->>G: merge a main
  J->>G: poll SCM detecta main
  J->>J: Validate + Package + Archive
  J->>N: copia dist/ a /waterx/ + VERSION (sha, build)
  J->>N: curl -H "Host: vox4u.voxtilabs.cl" -> HTTP 200
```

## Qué es real y qué no

| Capa | Estado |
|---|---|
| Jenkins multibranch en la VPS | Real, en ejecución |
| Staging actual en `https://vox4u.voxtilabs.cl/waterx/` | Verificado HTTP 200 con certificado válido |
| Dominio solicitado `al3.voxtilabs.cl` | DNS apunta a hosting externo (216.198.79.x); falta apuntar a VPS y configurar vhost/cert |
| GitHub Actions | Deshabilitado (CI exclusivo Jenkins) |
| HTTPS | Activo para `vox4u.voxtilabs.cl`; pendiente para `al3.voxtilabs.cl` |
| ESP32-CAM / OCR | Pendiente (hardware de Bruno) |
| Mistral | Clave verificada; aún no conectada al flujo |

## Datos verificados

- Jenkins: `main` build #4 SUCCESS (sha `aa58bc9`); `feat/lino-backend` build #1 SUCCESS (sha `9c68c72`).
- Staging verificado: `https://vox4u.voxtilabs.cl/waterx/` (HTTP 200; build #7, sha `2f860a2`). Mantener `/waterx/` por compatibilidad técnica.
- Dominio solicitado `al3.voxtilabs.cl`: aún resuelve a `216.198.79.x` y devuelve 404; configurar DNS al IP de la VPS, vhost nginx y certificado antes de mover el staging.
- Repositorio y job Jenkins siguen llamándose WaterX/`waterx`; el producto se llama AlCubico.
- Actualizar este diagrama en cada cambio de topología.
