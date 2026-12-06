# WaterX — Infraestructura

Diagrama de la infraestructura real de la hackatón (Jenkins en la VPS, nginx, staging).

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
    NG["nginx :80<br/>server_name vox4u.voxtilabs.cl"]
    STG["/var/www/vox4u-public/waterx/<br/>index.html · styles.css · app.js<br/>SHA256SUMS · VERSION"]

    LITE["LiteLLM :4000"]
    QDR["Qdrant (MCP shared_memory)"]
  end

  GH -->|poll SCM H/5| JK
  JK --> CI
  JK --> CD
  CD -->|copia dist/ + VERSION| STG
  STG --- NG
  NG -->|HTTP 200| PUB["http://vox4u.voxtilabs.cl/waterx/<br/>staging público"]

  DEV -.->|coordinación| QDR
  CI -.->|modelos de IA| LITE
```

## Flujo de un cambio

```mermaid
sequenceDiagram
  participant D as Dev
  participant G as GitHub (WaterX)
  participant J as Jenkins (VPS)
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
| Staging en `vox4u.voxtilabs.cl/waterx/` | Real, HTTP 200 |
| GitHub Actions | Deshabilitado (CI exclusivo Jenkins) |
| HTTPS | Pendiente (solo HTTP) |
| ESP32-CAM / OCR | Pendiente (hardware de Bruno) |
| Mistral | Clave verificada; aún no conectada al flujo |

## Datos verificados

- Jenkins: `main` build #4 SUCCESS (sha `aa58bc9`); `feat/lino-backend` build #1 SUCCESS (sha `9c68c72`).
- Staging: `http://vox4u.voxtilabs.cl/waterx/` → HTTP 200; `VERSION` reporta sha y build.
- Actualizar este diagrama en cada cambio de topología.
