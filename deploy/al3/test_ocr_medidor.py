import unittest
from pathlib import Path

from PIL import Image

from ocr_medidor import lectura_coincidente, lectura_segmentada
from ocr_segmentado import ANCLAS, MARCAS_ESFERA, alinear_ruedas, reencuadrar_esfera


def word(text, top, score, angle=0):
    xs = (0.28, 0.72, 0.72, 0.28) if angle == 0 else (0.72, 0.28, 0.28, 0.72)
    return {
        'BlockType': 'WORD', 'Text': text, 'Confidence': score,
        'Geometry': {
            'RotationAngle': angle, 'Polygon': [{'X': x} for x in xs],
            'BoundingBox': {'Left': .28, 'Width': .44, 'Top': top, 'Height': .05},
        },
    }


class LecturaMedidorTest(unittest.TestCase):
    bands = [(0.41, 0.49), (0.50, 0.58)]

    def test_corrige_180_grados_y_conserva_ceros(self):
        values = [word('800000', .42, 48, 180), word('000008', .52, 74)]
        self.assertEqual(lectura_coincidente(values, self.bands), ('000008', (48, 74)))

    def test_conserva_una_lectura_nueva_distinta(self):
        values = [word('123456', .42, 70), word('654321', .52, 61, 180)]
        self.assertEqual(lectura_coincidente(values, self.bands), ('123456', (70, 61)))

    def test_no_completa_digitos_inexistentes_o_lecturas_incompatibles(self):
        first = word('000008', .42, 71)
        for second in (word('00008', .52, 99), word('800000', .52, 89),
                       word('000008', .52, 24), word('000008', .30, 93)):
            self.assertIsNone(lectura_coincidente([first, second], self.bands))


class LecturaSegmentadaTest(unittest.TestCase):
    bands = [(index / 6, (index + 1) / 6) for index in range(6)]

    def test_acepta_todos_los_digitos_si_dos_metodos_coinciden(self):
        values = [word('000019', .19, 82), word('910000', .36, 61, 180)]
        self.assertEqual(lectura_segmentada(values, self.bands), ('000019', (82, 61)))

    def test_rechaza_las_dos_variantes_del_mismo_metodo(self):
        values = [word('000008', .19, 96), word('000008', .69, 93)]
        self.assertIsNone(lectura_segmentada(values, self.bands))

    def test_rechaza_una_lectura_fuerte_en_conflicto(self):
        values = [word('000008', .19, 96), word('000008', .36, 73), word('000018', .53, 84)]
        self.assertIsNone(lectura_segmentada(values, self.bands))

    def test_rechaza_coincidencia_de_baja_confianza_y_digitos_incompletos(self):
        for second in (word('00008', .36, 92), word('000008', .36, 44)):
            self.assertIsNone(lectura_segmentada([word('000008', .19, 69), second], self.bands))
        self.assertIsNone(lectura_segmentada([word('000008', .19, 69), word('000008', .36, 67)], self.bands))

    def test_recorte_responde_al_desplazamiento_de_la_ventana(self):
        with Image.open(Path(__file__).with_name('anclas_al3.png')) as anchors:
            for movement, crop in ((0, (5, 0)), (7, (22, 0)), (22, None)):
                photo = Image.new('RGB', (1600, 1200), (70, 70, 70))
                row = 0
                for x, y, width, height in ANCLAS:
                    photo.paste(anchors.crop((0, row, width, row + height)), (x + movement, y))
                    row += height
                self.assertEqual(alinear_ruedas(photo), crop)

    def test_compensa_desnivel_izquierdo_aunque_cambie_el_recorte_horizontal(self):
        with Image.open(Path(__file__).with_name('anclas_al3.png')) as anchors:
            for movements in (((3, 9), (3, 3), (3, 2)), ((7, 9), (7, 3), (7, 2)),
                              ((9, 10), (1, 3), (7, 3))):
                photo = Image.new('RGB', (1600, 1200), (70, 70, 70))
                row = 0
                for (x, y, width, height), (horizontal, vertical) in zip(ANCLAS, movements):
                    photo.paste(anchors.crop((0, row, width, row + height)), (x + horizontal, y + vertical))
                    row += height
                self.assertEqual(alinear_ruedas(photo), (22, 9))

    def test_rechaza_si_no_se_ve_el_marco(self):
        self.assertIsNone(alinear_ruedas(Image.new('RGB', (1600, 1200), 'black')))

    def test_recupera_fila_desplazada_comparando_marcas_fuera_del_contador(self):
        with Image.open(Path(__file__).with_name('marcas_esfera_al3.png')) as anchors:
            for movement, crop in ((118, (22, 9)), (210, (32, 15))):
                with self.subTest(movement=movement):
                    photo = Image.new('RGB', (1600, 1200), (70, 70, 70))
                    row = 0
                    for x, y, width, height in MARCAS_ESFERA:
                        mark = anchors.crop((0, row, width, row + height)).resize((2 * width, 2 * height))
                        photo.paste(mark, (2 * x + movement, 2 * y - 28))
                        row += height
                    photo.paste((255, 0, 120), (250 + movement, 192, 270 + movement, 212))
                    aligned = reencuadrar_esfera(photo)
                    self.assertIsNotNone(aligned)
                    image, offset = aligned
                    self.assertEqual(image.getpixel((260, 230)), (255, 0, 120))
                    self.assertEqual(offset, crop)

    def test_rechaza_reencuadre_sin_marcas_fijas(self):
        self.assertIsNone(reencuadrar_esfera(Image.new('RGB', (1600, 1200), 'black')))


if __name__ == '__main__':
    unittest.main()
