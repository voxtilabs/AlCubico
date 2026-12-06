# Firmware del medidor AlCubico

El proyecto PlatformIO usa la placa AI Thinker ESP32-CAM. Compila con `pio run` desde esta carpeta y selecciona el puerto de la placa al grabar con `pio run -t upload --upload-port COM6`. Sustituye `COM6` por el puerto conectado.

La cámara envía el JPEG original a AWS IoT Core con MQTT y el certificado del dispositivo. El aprovisionamiento de Wi-Fi y del certificado se guarda en NVS mediante la consola serie. La autoridad raíz de Amazon incluida en el código es pública.

El modo de prueba toma una foto aproximadamente cada 30 segundos. El modo diario usa tres horas programadas y entra en suspensión profunda entre capturas. La consola serie admite `SET_SCHEDULE` seguido de un tabulador y `TEST` o `DAILY`. El modo temporal `ALIGN` se pierde al apagar la placa.
