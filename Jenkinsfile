// AlCubico — React/Vite frontend + TypeScript backend; repo tecnico WaterX.
// main y feat/* con sondeo SCM H/5.
// Setup -> Typecheck -> unit tests -> Vite build + smoke -> Archive. Staging solo por petición manual en main.
// La rama de diseño archiva su vista previa de frontend entre Typecheck y unit tests.
// Staging: copia el artefacto a /var/www/vox4u-public/waterx (nginx).
// DNS de al3.voxtilabs.cl aun debe apuntar a la VPS.

pipeline {
  agent any

  options {
    timestamps()
    disableConcurrentBuilds()
  }

  parameters {
    booleanParam(name: 'PUBLICAR_STAGING', defaultValue: false, description: 'Publicar el artefacto de main en staging técnico')
  }

  triggers {
    pollSCM('H/5 * * * *')
  }

  environment {
    STAGING_DIR = '/var/www/vox4u-public/waterx'
  }

  stages {
    stage('Setup TypeScript') {
      steps {
        echo 'Instalando herramientas de desarrollo fijadas por pnpm-lock.yaml'
        sh '''
          set -eu
          node --version
          node -e "const major = Number(process.versions.node.split('.')[0]); if (major < 24) { console.error('Node.js 24 or newer is required; found ' + process.version); process.exit(1); }"
          expected_pnpm="$(node -p "require('./package.json').packageManager")"
          actual_pnpm="pnpm@$(pnpm --version)"
          if [ "$actual_pnpm" != "$expected_pnpm" ]; then
            echo "Expected $expected_pnpm, found $actual_pnpm" >&2
            exit 1
          fi
          pnpm install --frozen-lockfile
        '''
      }
    }

    stage('Typecheck') {
      steps {
        echo 'Typecheck estricto en Node 24'
        sh 'pnpm typecheck'
      }
    }

    stage('Archive Frontend Preview') {
      when { branch pattern: 'feat/al3-diseno-portales', comparator: 'EQUALS' }
      steps {
        catchError(buildResult: 'FAILURE', stageResult: 'FAILURE', catchInterruptions: false) {
          echo 'Construyendo y verificando la vista previa de frontend para /demo-alcubico/'
          sh 'pnpm build --base=/demo-alcubico/'
          sh 'node tools/pack.js'
          sh 'node scripts/smoke.cjs'
          archiveArtifacts artifacts: 'dist/**', fingerprint: true, allowEmptyArchive: false
        }
      }
    }

    stage('Validate') {
      steps {
        echo 'Suite de pruebas en Node 24'
        sh 'pnpm test'
      }
    }

    stage('Build and Package') {
      when { not { branch pattern: 'feat/al3-diseno-portales', comparator: 'EQUALS' } }
      steps {
        echo 'Construyendo frontend Vite/React y sellando artefacto dist/'
        sh 'pnpm build'
        sh 'node tools/pack.js'
        sh 'node scripts/smoke.cjs'
      }
    }

    stage('Archive') {
      when { not { branch pattern: 'feat/al3-diseno-portales', comparator: 'EQUALS' } }
      steps {
        echo 'Archivando artefacto verificado'
        archiveArtifacts artifacts: 'dist/**', fingerprint: true, allowEmptyArchive: false
      }
    }

    stage('Publish Staging') {
      when { allOf { branch 'main'; expression { params.PUBLICAR_STAGING == true } } }
      steps {
        echo 'Publicando en staging (solo main) y verificando por HTTP'
        sh '''
          set -eu
          mkdir -p "$STAGING_DIR"
          cp -a dist/. "$STAGING_DIR"/
          # marcador de version desplegada
          printf 'sha=%s\\nbuild=%s\\nfecha=%s\\n' "$GIT_COMMIT" "$BUILD_NUMBER" "$(date -u +%FT%TZ)" > "$STAGING_DIR/VERSION"
          echo "--- VERSION ---"; cat "$STAGING_DIR/VERSION"
          echo "--- curl staging HTTPS /waterx/ con DNS fijado a la VPS ---"
          # La VPS valida el vhost al3 y su certificado aunque los resolvers externos aún convergen.
          curl -fsS -o /dev/null -w 'HTTP %{http_code}\\n' --resolve al3.voxtilabs.cl:443:127.0.0.1 https://al3.voxtilabs.cl/waterx/
        '''
      }
    }
  }

  post {
    success {
      echo 'AlCubico: pruebas OK, artefacto archivado.'
    }
    failure {
      echo 'AlCubico: fallo en validacion, empaquetado, smoke o publicacion.'
    }
  }
}
