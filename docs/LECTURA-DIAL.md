# Lectura de dial con evidencia

## 1. Objetivo
Leer el número de m³ de la foto de un medidor mecánico de agua, con evidencia y abstenciones. La salida debe indicar si la lectura es validada o requiere revisión humana; no debe rellenar dígitos faltantes.

## 2. Regla de oro
Si un dígito está tapado, con reflejo, desenfocado o una rueda está entre dos números, NO adivinar: devolver `estado: 'revision'` y pedir otra foto. Nunca usar la lectura anterior para “completar” dígitos.

## 3. Dígitos válidos
Solo los dígitos negros sobre fondo blanco representan m³ enteros; los rojos son decimales y NO entran en el cobro. Los dígitos rojos pueden mostrarse como contexto, pero no deben sumarse ni usarse para validar el valor.

## 4. Pipeline mínimo
1. Recortar la zona de dígitos del dial.
2. Normalizar la imagen: recorte, contraste, nitidez, corrección de perspectiva/brillo y enmascarado de reflejos.
3. Leer con dos métodos independientes:
   - Mistral OCR con vision.
   - OCR local.
4. Comparar solo los dígitos enteros negros.
5. Exigir acuerdo entre ambos métodos para `estado: 'validada'`.
6. Si no hay acuerdo, si falta evidencia o si hay ambigüedad, devolver `estado: 'revision'` y solicitar otra foto.

## 5. Estructura JSON de salida
```json
{
  "valorM3": 12345,
  "confianza": 0.92,
  "estado": "validada",
  "digitos": [
    {"posicion": 1, "valor": "1", "color": "negro", "evidencia": "bbox/score"}
  ],
  "motivos": []
}
```

- `valorM3`: número entero en m³ si está validado; `null` si el estado es `revision`.
- `confianza`: valor entre 0 y 1; en `revision` puede ser bajo o `null`, pero no debe inflar la confianza.
- `estado`: `'validada'` o `'revision'`.
- `digitos`: lista de dígitos negros enteros leídos, con posición y evidencia; no incluye decimales rojos como parte del cobro.
- `motivos`: lista de razones, por ejemplo `["digito_tapado", "sin_acuerdo_ocr", "reflejo"]`.

## 6. Prueba con 10 fotos etiquetadas a mano
Crear un conjunto de 10 fotos con etiqueta manual de m³ enteros. Cada foto debe anotar: valor correcto, dígitos negros enteros, dígitos rojos, si hay rueda entre números, si hay reflejo/tapa y si es ambigua.

Medir:
- Aciertos: fotos validadas con valor correcto.
- Abstenciones: fotos marcadas como `revision`.
- Errores aceptados: fotos validadas con valor incorrecto.

Meta: 0 errores aceptados entre las fotos ambiguas; las ambiguas deben terminar en `revision`, no en `validada`.

## 7. Errores típicos y cómo evitarlos
- Reflejo o brillo: enmascarar/normalizar y exigir evidencia; si persiste, `revision`.
- Dígito entre dos ruedas: no interpolar; pedir otra foto.
- Confundir 6/8/9 o 0/O: comparar con ambos métodos y exigir acuerdo.
- Confundir 1/7: revisar con evidencia de contorno y no aceptar sin acuerdo.
- Incluir decimales rojos: excluirlos del valor de cobro.
- Recorte incorrecto: validar que la zona de dígitos esté completa antes de leer.
- Sesgo por lectura anterior: ignorar lecturas previas; usar solo la foto actual.
- OCR local y Mistral en desacuerdo: no resolver por mayoría; devolver `revision`.
- Foto borrosa o con ángulo extremo: rechazar como `revision` y pedir otra captura.