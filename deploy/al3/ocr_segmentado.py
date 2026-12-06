"""Flatten illumination and isolate the ink of the six AL3 meter wheels."""

from io import BytesIO
from pathlib import Path
from statistics import median

import cv2
import numpy as np
from PIL import Image, ImageOps

from ocr_medidor import GLYPHS, WIDE, documento_medidor, rectificar


ALTO_PANEL = 190
ANCLAS = ((390, 452, 136, 100), (1080, 477, 180, 135), (1260, 427, 170, 108))
RADIO_BUSQUEDA = 30
MARCAS_ESFERA = ((207, 254, 208, 190), (570, 348, 119, 142), (260, 478, 155, 73), (49, 344, 63, 122))
RADIO_ESFERA = 93
MARCAS_INTERIORES = ((36, 28, 138, 128), (10, 10, 79, 95), (15, 7, 118, 59), (0, 0, 63, 122))


def alinear_ruedas(image):
    """Use three fixed marks on the window surround to select its calibrated crop."""
    gray = np.asarray(image.convert('L'))
    with Image.open(Path(__file__).with_name('anclas_al3.png')) as reference:
        atlas = np.asarray(reference)
    matches = {}
    row = 0
    margin = RADIO_BUSQUEDA
    for index, (x, y, width, height) in enumerate(ANCLAS):
        tile = atlas[row:row + height, :width]
        row += height
        search = gray[y - margin:y + height + margin, x - margin:x + width + margin]
        template = cv2.GaussianBlur(tile, (7, 7), 1.5)
        search = cv2.GaussianBlur(search, (7, 7), 1.5)
        _, score, _, (left, top) = cv2.minMaxLoc(cv2.matchTemplate(search, template, cv2.TM_CCOEFF_NORMED))
        if score >= .95:
            matches[index] = (left - margin, top - margin)
    if len(matches) < 2:
        return None

    # The outer marks distinguish the lowered edge from an ambiguous middle match.
    if 0 in matches and 2 in matches:
        left_x, left_y = matches[0]
        right_x, right_y = matches[2]
        if (-6 <= left_x <= 13 and -6 <= right_x <= 13 and abs(left_x - right_x) <= 5
                and 7 <= left_y <= 13 and -4 <= right_y <= 8 and 4 <= left_y - right_y <= 10):
            return 22, 9

    horizontal = median(x for x, _ in matches.values())
    vertical = median(y for _, y in matches.values())
    agreeing = [(x, y) for x, y in matches.values() if abs(x - horizontal) <= 5 and abs(y - vertical) <= 5]
    if len(agreeing) < 2 or not -6 <= horizontal <= 13 or not -10 <= vertical <= 8:
        return None
    return (5 if horizontal < 4 else 22), 0


def aislar_tinta(wide, index, mode, offset):
    top_x, bottom_x, width, top, bottom = GLYPHS[index]
    horizontal, vertical = offset
    top_x += horizontal
    bottom_x += horizontal
    top += vertical - 3
    bottom += vertical + 2
    quad = (top_x, top, bottom_x, bottom, bottom_x + width, bottom, top_x + width, top)
    tile = wide.transform((104, 126), Image.Transform.QUAD, quad, Image.Resampling.BICUBIC)
    red, green, blue = cv2.split(np.asarray(tile))
    family = mode % 3
    if index >= 4:
        signal = cv2.subtract(red, np.maximum(green, blue))
    elif family == 1:
        signal = cv2.subtract(cv2.GaussianBlur(green, (0, 0), 10), green)
    elif family == 2:
        background = cv2.morphologyEx(green, cv2.MORPH_CLOSE, np.ones((33, 28), dtype=np.uint8))
        signal = cv2.subtract(background, green)
    else:
        signal = 255 - green

    # Exclude reflections from the rim and fragments of adjacent wheels.
    signal = cv2.GaussianBlur(signal, (5, 5), 1.)[5:121, 9:95]
    cutoff, mask = cv2.threshold(signal, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    if mode >= 3:
        _, mask = cv2.threshold(signal, cutoff + 2, 255, cv2.THRESH_BINARY)
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, np.ones((4, 3), dtype=np.uint8))
    count, labels, stats, centers = cv2.connectedComponentsWithStats(mask)
    ink = np.zeros(labels.shape, dtype=np.uint8)
    for label in range(1, count):
        _, _, _, height, area = stats[label]
        if area > 25 and height >= 9 and 5 < centers[label][0] < signal.shape[1] - 5:
            ink[labels == label] = 255
    return Image.fromarray(255 - ink)


def transformar_esfera(gray, atlas, *, amplio):
    expected, found = [], []
    row = 0
    margin_x, margin_y = (148, 55) if amplio else (RADIO_ESFERA, RADIO_ESFERA)
    for index, (x, y, width, height) in enumerate(MARCAS_ESFERA):
        tile = atlas[row:row + height, :width]
        row += height
        if amplio:
            inner_x, inner_y, width, height = MARCAS_INTERIORES[index]
            tile = tile[inner_y:inner_y + height, inner_x:inner_x + width]
            x, y = x + inner_x, y + inner_y
        left, top = max(0, x - margin_x), max(0, y - margin_y)
        search = gray[top:y + height + margin_y, left:x + width + margin_x]
        _, score, _, (dx, dy) = cv2.minMaxLoc(cv2.matchTemplate(search, tile, cv2.TM_CCOEFF_NORMED))
        if score >= .90:
            expected.append((2 * x + width, 2 * y + height))
            found.append((2 * (left + dx) + width, 2 * (top + dy) + height))
    if len(expected) < 3:
        return None
    matrix, inliers = cv2.estimateAffinePartial2D(np.float32(expected), np.float32(found),
                                                  method=cv2.RANSAC, ransacReprojThreshold=14 if amplio else 5)
    if matrix is None or np.count_nonzero(inliers) < 3:
        return None
    scale = np.hypot(matrix[0, 0], matrix[0, 1])
    if not .96 <= scale <= 1.04 or abs(matrix[0, 1]) > (.08 if amplio else .035):
        return None
    return matrix


def reencuadrar_esfera(image):
    """Restore the pilot pose using fixed dial features below the number wheels."""
    rgb = np.asarray(image)
    gray = cv2.resize(cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY), (800, 600), interpolation=cv2.INTER_AREA)
    gray = cv2.GaussianBlur(gray, (7, 7), 1.5)
    with Image.open(Path(__file__).with_name('marcas_esfera_al3.png')) as reference:
        atlas = np.asarray(reference)
    matrix = transformar_esfera(gray, atlas, amplio=False)
    offset = 22, 9
    if matrix is None:
        matrix = transformar_esfera(gray, atlas, amplio=True)
        offset = 32, 15
    if matrix is None:
        return None
    # Only use a corrected crop if its six glyphs lie inside the original image.
    panel = np.float32([(28, 150), (1290, 218), (1290, 500), (28, 388)])
    corners = cv2.transform(panel[None, :, :], matrix)[0]
    if np.any(corners < 0) or np.any(corners >= image.size):
        return None
    aligned = cv2.warpAffine(rgb, matrix, image.size, flags=cv2.INTER_CUBIC | cv2.WARP_INVERSE_MAP,
                             borderMode=cv2.BORDER_REPLICATE)
    return Image.fromarray(aligned), offset


def documento_medidor_segmentado(jpeg):
    profile = documento_medidor(jpeg)
    if profile is None:
        return None
    baseline, _ = profile
    with Image.open(BytesIO(jpeg)) as image:
        upright = ImageOps.exif_transpose(image).convert('RGB').transpose(Image.Transpose.ROTATE_180)
    offset = alinear_ruedas(upright)
    if offset is None:
        aligned = reencuadrar_esfera(upright)
        if aligned is None:
            return baseline, []
        upright, offset = aligned
        with BytesIO() as buffer:
            upright.transpose(Image.Transpose.ROTATE_180).save(buffer, 'JPEG', quality=96)
            aligned_jpeg = buffer.getvalue()
        baseline, _ = documento_medidor(aligned_jpeg)
        with Image.open(BytesIO(aligned_jpeg)) as image:
            upright = image.convert('RGB').transpose(Image.Transpose.ROTATE_180)
    with Image.open(BytesIO(baseline)) as image:
        context = image.convert('RGB')
    wide = rectificar(upright, WIDE)
    page = Image.new('RGB', (context.width, context.height + 6 * ALTO_PANEL), 'white')
    page.paste(context, (0, 0))
    bands = []
    for mode in range(6):
        top = context.height + ALTO_PANEL * mode
        for index in range(len(GLYPHS)):
            digit = aislar_tinta(wide, index, mode, offset).resize((77, 105), Image.Resampling.LANCZOS)
            page.paste(digit, (347 + index * 96, top + 30))
        bands.append(((top + 30) / page.height, (top + 135) / page.height))
    with BytesIO() as buffer:
        page.save(buffer, 'JPEG', quality=92)
        return buffer.getvalue(), bands
