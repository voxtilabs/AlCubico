// WaterX — pipeline declarativo.
// Rama main con sondeo SCM H/5. Validar -> empaquetar -> archivar + smoke.
// Sin deploy: el pipeline termina en artefacto archivado.

pipeline {
  agent any

  options {
    timestamps()
    // Evita colas de builds para sondeos consecutivos
    disableConcurrentBuilds()
  }

  triggers {
    pollSCM('H/5 * * * *')
  }

  stages {
    stage('Validate') {
      steps {
        echo 'Corriendo pruebas (node --test, sin dependencias)'
        sh 'node --version'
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
  }

  post {
    success {
      echo 'WaterX: pruebas OK, artefacto archivado. Sin deploy (decision explicita fuera del pipeline).'
    }
    failure {
      echo 'WaterX: fallo en validacion, empaquetado o smoke.'
    }
  }
}
