# Telemetría del piloto de AlCubico

La cuenta `WX-000001` consulta el medidor `al3-meter-01` en AWS Ohio. El servicio local responde en el puerto 3101 y usa `AL3_TELEMETRIA_AWS_URL` para consultar el lector de 30 días. Las credenciales `telemetria-token` y `lector-token` las entrega systemd. `AL3_PORTAL_AUTH_PORT` corresponde al puerto local del servidor de acceso que atiende el portal activo.

El lector de AWS del piloto conserva su vista durante 15 segundos y el servicio consulta el origen cada 20 segundos. La Oficina muestra la última captura recibida y la última lectura validada con sus fechas propias.

El proxy publica `/demo-alcubico/api/telemetria` y `/demo-alcubico/api/telemetria/foto/` hacia `/api/telemetria/cliente` y `/api/telemetria/cliente/foto/`, respectivamente. La cookie se verifica contra `/api/auth/me` antes de enviar el diario o una foto. El número de cliente del piloto y las referencias a fotos solo se incluyen en esa vista.

## Evidencia privada de S3

El lector de AWS mantiene sus rutas `/summary`, `/daily` y `/captures`. Después de verificar su token de origen, su adaptador HTTP llama `evidencia_s3.read_photo(event, json_response)`. Si la función devuelve un resultado, el adaptador lo envía directamente. Empaqueta el módulo con el lector y configura `AL3_EVIDENCE_BUCKET` con el bucket de originales. El rol requiere `s3:GetObject` sobre `original/al3-meter-01/*.jpg` en ese bucket. La foto se sirve por el portal y el bucket conserva el acceso privado.

Si el lector de métricas y el lector de JPEG usan roles distintos, publica `evidencia_s3.lambda_handler` como función de evidencia con acceso al mismo prefijo, `METER_ID=al3-meter-01` y el token protegido del lector. Configura `AL3_EVIDENCE_AWS_URL` en el servicio. La Oficina arma la galería con las capturas recientes de AWS y recupera sus JPEG bajo demanda autenticada. Esta configuración tiene prioridad sobre la galería local.

Cuando el lector carece de permiso para consultar S3, `AL3_EVIDENCE_LOCAL_DIR` permite exhibir copias ya descargadas desde AWS IoT en una carpeta privada del servidor. El servicio usa `fotos.json` con hasta seis entradas de `id`, `fecha` ISO y `estado`, junto al JPEG `<id>.jpg`. La colección requiere actualización explícita mientras se usa esa opción.

Voxia recibe el resumen por `POST /api/telemetria/canales`, con el token de servicio y el identificador autorizado en `AL3_TELEMETRIA_VOXIA_TENANT`. La consulta de compatibilidad de la demo por `/api/ingesta?accountId=WX-000001` se limita al resumen.

## Perfil de OCR para el medidor de seis ruedas

`ocr_medidor.py` rectifica la fila según el encuadre de montaje del piloto. `ocr_segmentado.py` compara tres recortes del marco fijo en `anclas_al3.png` para ubicar la fila. Si la fila cae fuera de ese ajuste, corrige el encuadre cuando coinciden al menos tres marcas de la esfera en `marcas_esfera_al3.png` y la fila completa cabe en la foto. Una búsqueda más amplia usa la parte interior de las marcas para detectar desplazamientos laterales y giros mayores. Luego aísla la tinta y compensa la iluminación en cada rueda. El Lambda envía un documento por captura a Textract y acepta seis dígitos cuando coinciden dos tratamientos distintos, al menos uno con 70 % de confianza, y no hay una lectura incompatible con 60 % o más. El ángulo y el polígono de Textract determinan el orden de los dígitos. El JPEG de S3 conserva la captura original. Las coordenadas se calibran para el montaje del piloto.

El perfil contempla un recorte más bajo cuando las dos marcas exteriores del marco confirman un desnivel en el lado izquierdo. El cambio de recorte conserva las mismas reglas de validación OCR.

`integrar_ocr_medidor.py` aplica el perfil a una copia del Lambda de ingesta. Empaqueta `ocr_medidor.py`, `ocr_segmentado.py`, `anclas_al3.png` y `marcas_esfera_al3.png` junto al controlador. Conserva la capa Pillow y añade una capa Python 3.13 ARM64 con `opencv-python-headless==4.13.0.92` y `numpy==2.3.5` en el directorio `python/` de la capa. Las capturas ambiguas quedan en revisión. Con dos decimales, `000008` corresponde a 0,08 m³, equivalentes a 80 L.
