"""Prepare and validate the six mechanical wheels of the AL3 pilot meter."""

from io import BytesIO
import re

from PIL import Image, ImageChops, ImageDraw, ImageEnhance, ImageFilter, ImageOps


WIDE = ((0, .11), (0, .33), (.81, .41), (.81, .18))
COLOR = ((.012, .142), (.012, .294), (.792, .387), (.792, .212))
POSITIONS = ((88, -26), (294, -15), (493, -4), (688, 0), (882, 14), (1080, 32))
GLYPHS = (
    (38, 69, 93, 41, 155), (236, 245, 98, 37, 153), (433, 432, 97, 36, 152),
    (632, 623, 98, 37, 151), (834, 809, 111, 37, 151), (1031, 1005, 112, 39, 150),
)


def rectificar(image, quad):
    coordinates = tuple(point * image.size[i] for corner in quad for i, point in enumerate(corner))
    return image.transform((1200, 204), Image.Transform.QUAD, coordinates, Image.Resampling.BICUBIC)


def fila_auxiliar(image):
    row = Image.new('L', (612, 174), 255)
    for index, (center, tilt) in enumerate(POSITIONS):
        left, right = center - 72, center + 62
        quad = (left + tilt, 33, left, 163, right, 163, right + tilt, 33)
        gray = image.transform((134, 124), Image.Transform.QUAD, quad, Image.Resampling.BICUBIC).getchannel('G')
        background = gray.filter(ImageFilter.MaxFilter(25)).filter(ImageFilter.MinFilter(25))
        ink = ImageOps.invert(ImageOps.autocontrast(ImageChops.subtract(background, gray), cutoff=3))
        ink = ink.point(lambda value: min(255, round(value * 255 / 230)))
        row.paste(ink.resize((79, 112), Image.Resampling.LANCZOS), (24 + index * 94, 28))
    return row


def fila_ruedas(image, separar_rojo):
    row = Image.new('L', (620, 164), 255)
    for index, (left_top, left_bottom, width, top, bottom) in enumerate(GLYPHS):
        quad = (left_top, top, left_bottom, bottom, left_bottom + width, bottom, left_top + width, top)
        tile = image.transform((96, 112), Image.Transform.QUAD, quad, Image.Resampling.BICUBIC)
        red, green, blue = tile.split()
        if separar_rojo and index >= 4:
            ink = ImageChops.subtract(red, ImageChops.lighter(green, blue))
        else:
            green = green.filter(ImageFilter.MedianFilter(3))
            ink = ImageChops.subtract(green.filter(ImageFilter.MaxFilter(31)), green)
        glyph = ImageOps.invert(ImageOps.autocontrast(ink, cutoff=(10, 5)))
        glyph = ImageEnhance.Contrast(glyph).enhance(1.1)
        row.paste(glyph.resize((80, 108)), (22 + index * 96, 28))
    return row


def documento_medidor(jpeg):
    with Image.open(BytesIO(jpeg)) as source:
        if source.format != 'JPEG' or source.size != (1600, 1200):
            return None
        upright = ImageOps.exif_transpose(source).convert('RGB').transpose(Image.Transpose.ROTATE_180)
    wide = rectificar(upright, WIDE)
    with BytesIO() as buffer:
        upright.save(buffer, 'JPEG', quality=88)
        buffer.seek(0)
        page_context = Image.open(buffer).convert('RGB')
    parts = [
        ImageOps.expand(wide, border=24, fill='white'),
        ImageOps.expand(rectificar(upright, COLOR), border=24, fill='white'),
        fila_auxiliar(wide), fila_ruedas(wide, False), fila_ruedas(wide, True), page_context,
    ]
    for part in parts:
        part.thumbnail((1170, 820), Image.Resampling.LANCZOS)
    offset = 115
    paper = Image.new('RGB', (1270, offset + sum(part.height + 38 for part in parts)), 'white')
    banner = Image.new('L', (290, 22), 255)
    ImageDraw.Draw(banner).text((4, 4), 'WATER METER  /  READ FROM LEFT TO RIGHT', fill=0)
    paper.paste(banner.resize((1160, 88), Image.Resampling.NEAREST), (54, 15))
    bands = []
    for index, part in enumerate(parts):
        paper.paste(part, ((paper.width - part.width) // 2, offset))
        if index in (3, 4):
            bands.append((offset / paper.height, (offset + part.height) / paper.height))
        offset += part.height + 38
    with BytesIO() as result:
        paper.save(result, 'JPEG', quality=92)
        return result.getvalue(), bands


def palabras_medidor(blocks, minimo):
    for block in blocks:
        digits = block.get('Text', '').strip()
        score = block.get('Confidence', 0)
        if block.get('BlockType') != 'WORD' or not re.fullmatch(r'[0-9]{6}', digits) or not minimo <= score <= 100:
            continue
        geometry = block.get('Geometry', {})
        angle = geometry.get('RotationAngle')
        polygon = geometry.get('Polygon', [])
        box = geometry.get('BoundingBox', {})
        left, width = box.get('Left', 0), box.get('Width', 0)
        if len(polygon) != 4 or not .20 <= left <= .37 or not .37 <= width <= .51:
            continue
        if angle == 180 and polygon[0]['X'] > polygon[1]['X']:
            digits = digits[::-1]
        elif angle != 0 or polygon[0]['X'] >= polygon[1]['X']:
            continue
        center = box.get('Top', 0) + box.get('Height', 0) / 2
        yield digits, score, center


def lectura_coincidente(blocks, bands):
    votes = [{}, {}]
    for digits, score, center in palabras_medidor(blocks, 25):
        for bounds, vote in zip(bands, votes):
            if bounds[0] <= center < bounds[1]:
                vote[digits] = max(score, vote.get(digits, 0))
    first, second = votes
    if len(first) != 1 or first.keys() != second.keys():
        return None
    digits, score = next(iter(first.items()))
    if max(score, second[digits]) < 35:
        return None
    return digits, (round(score, 2), round(second[digits], 2))


def lectura_segmentada(blocks, bands):
    votes = {}
    for digits, score, center in palabras_medidor(blocks, 45):
        for index, (start, end) in enumerate(bands):
            if start <= center < end:
                # Each family is rendered twice with slightly different thresholds.
                family = index % 3
                by_family = votes.setdefault(digits, {})
                by_family[family] = max(score, by_family.get(family, 0))
                break
    matching = [digits for digits, scores in votes.items() if len(scores) >= 2 and max(scores.values()) >= 70]
    if len(matching) != 1:
        return None
    digits = matching[0]
    if any(max(scores.values()) >= 60 for other, scores in votes.items() if other != digits):
        return None
    return digits, tuple(round(score, 2) for score in votes[digits].values())
