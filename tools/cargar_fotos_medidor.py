#!/usr/bin/env python3
"""Emitir SQL para guardar fotos de un medidor en el archivo de su suministro. No se conecta a ninguna base.

Uso: python3 -I tools/cargar_fotos_medidor.py --cuenta WX-000001 foto.jpg=2026-12-06T12:01 ... | psql -X -v ON_ERROR_STOP=1
La hora es la hora de América/Santiago, con precisión de minuto (la misma que muestra la oficina).
El identificador de cada fila sale del contenido de la foto: repetir la carga no duplica nada.
"""
import argparse
import base64
import hashlib
import re
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

LIMIT = 5 * 1024 * 1024
SANTIAGO = ZoneInfo('America/Santiago')


def identificador(digest):
    """UUID (versión 4 en forma) derivado del contenido de la foto."""
    value = bytearray(digest[:16])
    value[6] = (value[6] & 0x0F) | 0x40
    value[8] = (value[8] & 0x3F) | 0x80
    digits = value.hex()
    return '-'.join((digits[:8], digits[8:12], digits[12:16], digits[16:20], digits[20:]))


def tipo(raw):
    if raw.startswith(b'\xff\xd8\xff'): return 'image/jpeg'
    if raw.startswith(b'\x89PNG\r\n\x1a\n'): return 'image/png'
    return None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cuenta', required=True, help='Suministro al que pertenecen las fotos (WX-NNNNNN)')
    parser.add_argument('fotos', nargs='+', metavar='ARCHIVO=AAAA-MM-DDTHH:MM')
    args = parser.parse_args()
    if not re.fullmatch(r'WX-[0-9]{6}', args.cuenta):
        parser.error('Cuenta inválida.')
    filas, vistos = [], set()
    for item in args.fotos:
        nombre, separador, hora = item.rpartition('=')
        path = Path(nombre)
        try:
            if not separador: raise ValueError
            tomada = datetime.strptime(hora, '%Y-%m-%dT%H:%M').replace(tzinfo=SANTIAGO)
        except ValueError:
            parser.error(f'Hora inválida (se espera ARCHIVO=AAAA-MM-DDTHH:MM): {item}')
        if path.is_symlink() or not path.is_file() or path.stat().st_size > LIMIT:
            parser.error(f'Archivo inválido: {nombre}')
        raw = path.read_bytes()
        mime = tipo(raw)
        if not mime:
            parser.error(f'No es una foto JPEG o PNG: {nombre}')
        digest = hashlib.sha256(b'alcubico-foto:' + raw).digest()
        if digest in vistos:
            parser.error(f'Foto repetida: {nombre}')
        vistos.add(digest)
        filas.append((identificador(digest), tomada.isoformat(), mime, base64.b64encode(raw).decode('ascii')))
    print(r'\set ON_ERROR_STOP on')
    print('BEGIN;')
    for ident, tomada, mime, codificada in filas:
        print("INSERT INTO public.client_meter_photos (id,account_id,reading_id,taken_at,mime,picture) VALUES "
              f"('{ident}','{args.cuenta}',NULL,'{tomada}','{mime}',decode('{codificada}','base64')) ON CONFLICT (id) DO NOTHING;")
    print(f"SELECT count(*) AS fotos_del_suministro FROM public.client_meter_photos WHERE account_id='{args.cuenta}';")
    print('COMMIT;')


if __name__ == '__main__':
    main()
