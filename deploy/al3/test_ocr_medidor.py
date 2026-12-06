import unittest

from ocr_medidor import lectura_coincidente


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


if __name__ == '__main__':
    unittest.main()
