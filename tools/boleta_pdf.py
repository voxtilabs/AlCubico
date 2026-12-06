#!/usr/bin/env python3
"""Draw AlCubico bills in the visual system of the client office ficha and emit their SQL update.

Reads bills (JSON array, from PostgreSQL) on stdin. With --preview DIR it writes one PDF per
bill there. With --sql it prints a single transaction that replaces each bill's PDF by id.
Demo documents only: synthetic data, no tax validity, no payment methods.
"""
import argparse
import io
import json
import pathlib
import sys

from PIL import Image as PILImage
from reportlab.lib.colors import HexColor
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas

ROOT = pathlib.Path(__file__).resolve().parent.parent
W, H, M = 595.2756, 841.8898, 42
RIGHT = W - M
MARCA, TINTA, SECUNDARIO, BORDE, FRANJA = '#153750', '#182C3C', '#495F70', '#899FAE', '#E8F0F5'
BUENO, ALERTA = '#1F6B45', '#8A4B12'
MESES = 'enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre'.split()
ESTADO = {'paid': 'Pagada', 'unpaid': 'Impaga', 'unknown': 'Pago por confirmar'}
TITULO = {'boleta': 'Boleta de servicios de agua', 'factura': 'Factura de servicios de agua'}


def fonts():
    folder = ROOT / 'site/public/ficha-tarifaria'
    pdfmetrics.registerFont(TTFont('AL3', str(folder / 'AL3FichaSans-Regular.ttf')))
    pdfmetrics.registerFont(TTFont('AL3-B', str(folder / 'AL3FichaSans-Bold.ttf')))


def clean(value):
    return ' '.join(str(value or '').split()) or 'Sin datos'


def fecha(value):
    y, m, d = str(value)[:10].split('-')
    return f'{int(d)} {MESES[int(m) - 1][:3]} {y}'


def mes(periodo):
    y, m = str(periodo)[:7].split('-')
    return f'{MESES[int(m) - 1]} {y}'


def clp(value):
    return '$' + f'{value:,}'.replace(',', '.') if isinstance(value, int) else 'Pendiente'


def draw(bill):
    account = bill['account']; kind = bill.get('kind') if bill.get('kind') in TITULO else 'boleta'
    total, service = bill.get('totalClp'), bill.get('serviceAmountClp')
    saldo = total - service if isinstance(total, int) and isinstance(service, int) else 0
    pagada = bill.get('paymentStatus') == 'paid'
    out = io.BytesIO()
    c = canvas.Canvas(out, pagesize=(W, H), invariant=1, pageCompression=1)
    c.setTitle(f"AlCubico | {TITULO[kind]} {bill['folio']}"); c.setAuthor('AlCubico'); c.setSubject('Documento de demostración con datos sintéticos')

    def texto(x, y, value, size=9.5, bold=False, color=TINTA, derecha=False, maximo=None):
        value = clean(value); font = 'AL3-B' if bold else 'AL3'
        if maximo:
            while value and pdfmetrics.stringWidth(value, font, size) > maximo:
                value = (value[:-2] + '…') if len(value) > 3 else value[1:]
        c.setFillColor(HexColor(color)); c.setFont(font, size)
        (c.drawRightString if derecha else c.drawString)(x, y, value)

    def linea(x1, y1, x2, y2):
        c.setStrokeColor(HexColor(BORDE)); c.setLineWidth(.65); c.line(x1, y1, x2, y2)

    def caja(x, abajo, ancho, alto):
        c.setStrokeColor(HexColor(BORDE)); c.setLineWidth(.65); c.rect(x, abajo, ancho, alto, fill=0, stroke=1)

    def seccion(x, arriba, ancho, titulo):
        c.setFillColor(HexColor(FRANJA)); c.rect(x, arriba - 22, ancho, 22, fill=1, stroke=0)
        texto(x + 8, arriba - 15, titulo, 9.8, True, MARCA)

    # The brand file is a light alpha mask; paint it in the brand colour like the office ficha does.
    logo = PILImage.open(ROOT / 'site/public/marca-orilla.png').convert('RGBA')
    logo.putdata([(21, 55, 80, a) for _, _, _, a in logo.getdata()])
    c.drawImage(ImageReader(logo), M, 778 - logo.height * 0.38, width=logo.width * 0.76, height=logo.height * 0.76, mask='auto')
    texto(M, 742, TITULO[kind], 17, True, MARCA)
    texto(M, 726, 'Documento de demostración', 9.5, color=SECUNDARIO)
    contenido = RIGHT - M; cuenta = M + 231 + 13 + 68; ancho = RIGHT - cuenta
    seccion(cuenta, 799, ancho, 'N.º de cuenta'); caja(cuenta, 744, ancho, 55)
    texto(cuenta + 8, 755, account['accountId'], 17, True, MARCA, maximo=ancho - 16)
    texto(RIGHT, 726, 'Folio ' + bill['folio'], 9.5, color=SECUNDARIO, derecha=True, maximo=250)

    seccion(M, 704, contenido, 'Datos del suministro'); caja(M, 617, contenido, 87); linea(M + 231 + 58, 617, M + 231 + 58, 704)
    for x, y, lim, titulo, valor in [(M + 8, 667, 290, 'Titular del servicio', account['name']), (cuenta, 667, ancho - 10, 'Medidor', account['meter']),
                                     (M + 8, 640, 290, 'Dirección del servicio', account['address']), (cuenta, 640, ancho - 10, 'Tipo de servicio', account['tariff'])]:
        texto(x, y, titulo, 8.5, color=SECUNDARIO); texto(x, y - 13, valor, 10.5, True, maximo=lim)

    seccion(M, 594, contenido, 'Resumen del documento'); caja(M, 505, contenido, 89)
    tercio = contenido / 3
    for i, (titulo, valor, color) in enumerate([('Período', mes(bill['period']), TINTA), ('Estado', ESTADO.get(bill.get('paymentStatus'), 'Pago por confirmar'), BUENO if pagada else ALERTA),
                                                ('Vencimiento', fecha(bill['dueDate']), TINTA)]):
        x = M + i * tercio
        if i: linea(x, 505, x, 572)
        texto(x + 8, 553, titulo, 9, color=SECUNDARIO); texto(x + 8, 532, valor, 13, True, color, maximo=tercio - 16)

    seccion(M, 481, contenido, 'Detalle del cobro'); caja(M, 345, contenido, 136)
    filas = [('Servicio del período · ' + mes(bill['period']), service)]
    if saldo: filas.append(('Saldo anterior y ajustes', saldo))
    for i, (titulo, valor) in enumerate(filas):
        y = 440 - i * 23
        texto(M + 8, y, titulo, 10); texto(RIGHT - 8, y, clp(valor), 10, derecha=True)
    linea(M, 401, RIGHT, 401)
    texto(M + 8, 372, 'Total del documento', 11, True); texto(RIGHT - 8, 368, clp(total), 17, True, MARCA, derecha=True)
    texto(M + 8, 357, 'Pesos chilenos (CLP)', 8, color=SECUNDARIO)

    seccion(M, 321, contenido, 'Observaciones'); caja(M, 222, contenido, 99)
    nota = ['Documento de demostración con datos sintéticos.', 'No es un documento tributario y no habilita medios de pago.',
            'Pago registrado en el registro de cobranza.' if pagada else 'Sin pago registrado a la fecha de emisión.',
            'Consulta tus documentos en al3.voxtilabs.cl/demo-alcubico/#/cliente o escribe por WhatsApp.']
    for i, renglon in enumerate(nota): texto(M + 8, 281 - i * 18, renglon, 9.5 if i == 0 else 9, i == 0, TINTA if i == 0 else SECUNDARIO)
    linea(M, 61, RIGHT, 61)
    texto(M, 45, 'AlCubico · Oficina del cliente', 8.5, color=SECUNDARIO); texto(RIGHT, 45, 'Página 1 de 1', 8.5, color=SECUNDARIO, derecha=True)
    c.showPage(); c.save()
    return out.getvalue()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--preview', type=pathlib.Path); parser.add_argument('--sql', action='store_true'); args = parser.parse_args()
    bills = json.load(sys.stdin)
    if not isinstance(bills, list) or not bills: parser.error('Se espera una lista de boletas.')
    fonts(); generated = []
    for bill in bills:
        for key in ('id', 'folio', 'period', 'dueDate', 'paymentStatus'):
            if not bill.get(key): parser.error('Boleta incompleta.')
        if not bill['account'].get('accountId', '').startswith('WX-'): parser.error('Solo se admiten suministros de demostración.')
        data = draw(bill)
        if not data.startswith(b'%PDF-') or len(data) > 5 * 1024 * 1024: parser.error('PDF inválido.')
        generated.append((bill, data))
        if args.preview: args.preview.mkdir(parents=True, exist_ok=True); (args.preview / (bill['account']['accountId'] + '-' + bill['period'][:7] + '.pdf')).write_bytes(data)
    if args.sql:
        import base64
        print('\\set ON_ERROR_STOP on\nBEGIN;')
        for bill, data in generated:
            print(f"UPDATE public.client_bills SET pdf=decode('{base64.b64encode(data).decode()}','base64') WHERE id='{bill['id']}' AND account_id='{bill['account']['accountId']}' AND folio='{bill['folio']}';")
        print("""DO $$ BEGIN IF EXISTS (SELECT 1 FROM public.client_bills WHERE pdf IS NULL OR substring(pdf FROM 1 FOR 5) <> decode('255044462d','hex')) THEN RAISE EXCEPTION 'Boletas sin documento válido'; END IF; END $$;
COMMIT;""")
    print(f'{len(generated)} boletas generadas', file=sys.stderr)


if __name__ == '__main__': main()
