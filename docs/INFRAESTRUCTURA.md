# AlCubico — Infraestructura

AlCubico es el nombre del producto; WaterX identifica el repositorio GitHub y el job técnico de Jenkins. Nginx y Certbot ya tienen vhost y certificado para `al3.voxtilabs.cl`. El DNS público es inconsistente: algunos resolvers apuntan a la VPS y otros a Vercel. Forzando la IP VPS se verifica HTTPS 200; el acceso público normal puede caer en Vercel y devolver 404 hasta que se corrijan todos los registros DNS.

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
    NG["nginx :80/:443<br/>server_name al3.voxtilabs.cl<br/>Let's Encrypt activo"]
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
  J->>J: Validate (tsc --noEmit + 187 unit tests)
  Note over J: rama feat/* NO publica
  D->>G: merge a main
  J->>G: poll SCM detecta main
  J->>J: Validate + Vite build + smoke + Archive
  J->>N: copia dist/ a /waterx/ + VERSION (sha, build)
  J->>N: curl --resolve al3.voxtilabs.cl:443:127.0.0.1 -> HTTPS 200
```

## Qué es real y qué no

| Capa | Estado |
|---|---|
| Jenkins multibranch en la VPS | Real, en ejecución |
| Staging AlCubico en `https://al3.voxtilabs.cl/waterx/` | VPS: HTTPS 200 verificado al forzar IP 164.77.90.202 |
| DNS público de `al3.voxtilabs.cl` | Inconsistente: 1.1.1.1/9.9.9.9 -> VPS; 8.8.8.8 -> Vercel (216.198.79.x), que responde 404 |
| GitHub Actions | Deshabilitado (CI exclusivo Jenkins) |
| HTTPS | Certificado Let's Encrypt activo en la VPS; acceso externo normal depende de corregir DNS convergente |
| ESP32-CAM / OCR | Pendiente (hardware de Bruno) |
| Mistral | Clave verificada; aún no conectada al flujo |

## Datos verificados

- Jenkins: `main` build #9 SUCCESS (sha `182483e`); TypeScript Node 24, typecheck y 188 tests antes de la migración de UI.
- Framework UI en curso en rama local: React + Vite + TypeScript; verificación actual 187 unit tests + typecheck + Vite build + smoke.
- Staging: `https://al3.voxtilabs.cl/waterx/`; VPS build #9, sha `182483e`. HTTPS 200 comprobado al forzar `al3.voxtilabs.cl` a 164.77.90.202; HTTP redirige 301.
- DNS público inconsistente: resolvers 1.1.1.1/9.9.9.9 devuelven 164.77.90.202; 8.8.8.8 devuelve 216.198.79.1/65 (Vercel), que contesta `DEPLOYMENT_NOT_FOUND` 404. Corregir/remover esos registros Vercel para que el dominio sea estable.
- Repositorio y job Jenkins siguen llamándose WaterX/`waterx`; el producto se llama AlCubico.
- Actualizar este diagrama en cada cambio de topología.
