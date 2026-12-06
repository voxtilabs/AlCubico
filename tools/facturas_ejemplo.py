#!/usr/bin/env python3
"""Generate a reproducible AlCubico billing fixture, not a tax document."""
import argparse
import calendar
import json
import random
import uuid
from datetime import date, timedelta
from pathlib import Path
from reportlab.lib.colors import HexColor
from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas

MONTH = 'enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre'.split()
INK, BLUE, DIM, LINE = '#202923', '#263FC3', '#536157', '#D7DDD8'

def clp(n):
    return '$' + f'{n:,}'.replace(',', '.')

def fecha(d):
    return f'{d.day:02d} {MONTH[d.month-1][:3]} {d.year}'

def dataset(seed):
    r = random.Random(seed)
    acc = 'WX-' + str(r.randint(800000, 899999))
    name = 'Comunidad ' + r.choice(['Patio del Estero', 'Jardines del Cántaro', 'Patio de las Totoras'])
    address = r.choice(['Pasaje del Caudal', 'Calle Mirador de la Vertiente', 'Pasaje de la Acequia Clara']) + ' ' + str(r.randint(120, 990))
    comuna = r.choice(['La Florida', 'Macul', 'Ñuñoa', 'Peñalolén'])
    meter = 'AL3-' + str(r.randint(100000,999999))
    account = dict(accountId=acc, name=name, address=address, comuna=comuna, meter=meter, tariff='Servicio colectivo')
    prev = r.randint(420, 690)
    bills = []
    for month in range(6, 12):
        period = f'2026-{month:02d}'
        start = date(2026, month, 1) - timedelta(days=1)
        end = date(2026, month, calendar.monthrange(2026, month)[1]); issue = end + timedelta(days=1)
        volume = r.randint(9,19); current = prev + volume
        lines = [('Cargo fijo mensual', 1, 1260), ('Agua potable', volume, 617), ('Recolección de aguas servidas', volume, 458), ('Tratamiento de aguas servidas', volume, 312)]
        service = sum(q * rate for _,q,rate in lines)
        paid = month < 11
        bills.append(dict(id=str(uuid.uuid5(uuid.NAMESPACE_URL, f'alcubico:sample:{seed}:{period}')),kind='factura',folio=f'AL3-{month:02d}-{acc[3:]}', period=period, dueDate=(issue+timedelta(days=19)).isoformat(), issue=issue.isoformat(), start=start.isoformat(), end=end.isoformat(), previous=prev, current=current, volume=volume, lines=lines, serviceAmountClp=service,totalClp=service,paymentStatus='paid' if paid else 'unpaid',paidAt=(issue+timedelta(days=6)).isoformat() if paid else None, pdf=period+'.pdf'))
        prev=current
    return account,bills

def draw(target, account, b):
    c=canvas.Canvas(str(target),pagesize=A4,invariant=1,pageCompression=1)
    c.setTitle(f"AlCubico | Factura de muestra {b['folio']}"); c.setAuthor('AlCubico')
    W,H=A4; left=42; right=W-left
    def text(x,y,s,size=10,font='Helvetica',color=INK,align='left'):
        c.setFillColor(HexColor(color));c.setFont(font,size)
        (c.drawString if align=='left' else c.drawRightString)(x,H-y,str(s))
    def rule(y):
        c.setStrokeColor(HexColor(LINE)); c.setLineWidth(.65);c.line(left,H-y,right,H-y)
    def pair(x,y,title,value):
        text(x,y,title,9,color=DIM);text(x,y+15,value,12,'Helvetica-Bold')
    month=MONTH[int(b['period'][-2:])-1].capitalize()+' 2026'
    text(left,58,'AlCubico',25,'Helvetica-Bold',BLUE);text(right,50,'OFICINA VIRTUAL  /  AGUA POTABLE',9,'Helvetica-Bold',DIM,'right')
    text(right,66,'Datos sintéticos · Sin validez tributaria',9,color=DIM,align='right');rule(84)
    text(left,125,'Factura de servicios de agua',24,'Helvetica-Bold');text(left,148,f"{month}   /   Folio {b['folio']}",12,color=DIM)
    paid=b['paymentStatus']=='paid'; text(right,146,'PAGADA' if paid else 'IMPAGA',11,'Helvetica-Bold','#246342' if paid else '#844511','right')
    rule(165);pair(left,191,'Titular ficticio',account['name']);pair(345,191,'Número de cliente',account['accountId'])
    pair(left,237,'Dirección de suministro',account['address']);pair(345,237,'Comuna',account['comuna'])
    c.setFillColor(HexColor('#EFF2FB'));c.roundRect(left,H-347,right-left,68,6,fill=1,stroke=0)
    text(left+16,300,'Total facturado',10,color=DIM);text(left+16,330,clp(b['totalClp']),25,'Helvetica-Bold',BLUE)
    text(315,301,'Emitida el '+fecha(date.fromisoformat(b['issue'])),10);text(315,323,'Vence el '+fecha(date.fromisoformat(b['dueDate'])),11,'Helvetica-Bold')
    text(left,380,'Lectura del medidor',15,'Helvetica-Bold');text(right,380,account['meter'],10,'Courier',DIM,'right')
    pair(left,406,'Anterior · '+fecha(date.fromisoformat(b['start'])),str(b['previous'])+' m³');pair(221,406,'Actual · '+fecha(date.fromisoformat(b['end'])),str(b['current'])+' m³');pair(415,406,'Consumo del período',str(b['volume'])+' m³');rule(439)
    text(left,472,'Detalle del servicio',15,'Helvetica-Bold');text(right,472,'Pesos chilenos (CLP)',9,color=DIM,align='right')
    for x,label in [(left,'Concepto'),(335,'Cantidad'),(440,'Tarifa'),(right,'Importe')]: text(x,501,label,9,'Helvetica-Bold',DIM,'left' if x==left else 'right')
    rule(511)
    for i,(label,q,rate) in enumerate(b['lines']):
        y=533+i*26;text(left,y,label);text(335,y,'1 mes' if i==0 else f'{q} m³',align='right');text(440,y,clp(rate),align='right');text(right,y,clp(q*rate),align='right')
    rule(624);text(left,649,'Servicio del período',11,'Helvetica-Bold');text(right,649,clp(b['serviceAmountClp']),12,'Helvetica-Bold',align='right');text(left,672,'Saldo anterior',color=DIM);text(right,672,'$0',align='right');text(left,697,'Saldo pendiente de esta factura',12,'Helvetica-Bold');text(right,697,clp(0 if paid else b['totalClp']),14,'Helvetica-Bold',align='right')
    text(left,726,('Pago registrado el '+fecha(date.fromisoformat(b['paidAt']))) if paid else 'Sin pago registrado a la fecha del ejemplo.',9,color=DIM)
    rule(768);text(left,789,'EJEMPLO · SIN VALIDEZ TRIBUTARIA NI MEDIOS DE PAGO',9,'Helvetica-Bold',DIM);text(right,789,'1 / 1',9,color=DIM,align='right');text(left,807,'Titular, dirección, medidor, tarifas e importes ficticios. No emitido por una sanitaria.',9,color=DIM)
    c.showPage();c.save()

def main():
    parser=argparse.ArgumentParser();parser.add_argument('--seed',type=int,default=2606);parser.add_argument('--out',type=Path,required=True);args=parser.parse_args();out=args.out
    if out.exists() and any(out.iterdir()):parser.error('El directorio de salida debe estar vacío.')
    out.mkdir(parents=True,exist_ok=True);account,bills=dataset(args.seed)
    for b in bills:draw(out/b['pdf'], account,b)
    (out/'cuenta.json').write_text(json.dumps({'synthetic':True,'account':account,'bills':bills},ensure_ascii=False,indent=2)+'\n')
    print(account['accountId'],account['comuna'],bills[-1]['volume'],bills[-1]['totalClp'],out/bills[-1]['pdf'])
if __name__=='__main__':main()
