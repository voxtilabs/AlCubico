// WaterX — pipeline declarativo TypeScript.
// main y feat/* con sondeo SCM H/5.
// Validate (tests + typecheck) -> Package -> Archive + smoke. Publish SOLO en main.
// Staging: copia el artefacto a /var/www/vox4u-public/waterx (nginx).

pipeline {
  agent any

  options {
    timestamps()
    disableConcurrentBuilds()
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
        sh 'node --version'
        sh 'corepack enable'
        sh 'pnpm install --frozen-lockfile'
      }
    }

    stage('Validate') {
      steps {
        echo 'Typecheck estricto + suite de pruebas en Node 24'
        sh 'pnpm typecheck'
        sh 'node --test'
      }
    }

    stage('Package') {
      steps {
        echo 'Empaquetando sitio en dist/ con SHA256SUMS'
        sh 'node tools/pack.js'
      }
    }

    stage('Archive') {
      steps {
        echo 'Archivando artefacto y ejecutando smoke contra dist/'
        archiveArtifacts artifacts: 'dist/**', fingerprint: true, allowEmptyArchive: false
        sh 'node test/smoke.js'
      }
    }

    stage('Publish Staging') {
      when { branch 'main' }
      steps {
        echo 'Publicando en staging (solo main) y verificando por HTTP'
        sh '''
          set -eu
          mkdir -p "$STAGING_DIR"
          cp -f dist/index.html dist/styles.css dist/app.js dist/SHA256SUMS "$STAGING_DIR"/
          # marcador de version desplegada
          printf 'sha=%s\\nbuild=%s\\nfecha=%s\\n' "$GIT_COMMIT" "$BUILD_NUMBER" "$(date -u +%FT%TZ)" > "$STAGING_DIR/VERSION"
          echo "--- VERSION ---"; cat "$STAGING_DIR/VERSION"
          echo "--- curl staging /waterx/ (Host del sitio) ---"
          curl -fsS -o /dev/null -w 'HTTP %{http_code}\\n' -H "Host: vox4u.voxtilabs.cl" http://127.0.0.1/waterx/
        '''
      }
    }
  }

  post {
    success {
      echo 'WaterX: pruebas OK, artefacto archivado. En main, ademas publicado en staging.'
    }
    failure {
      echo 'WaterX: fallo en validacion, empaquetado, smoke o publicacion.'
    }
  }
}
