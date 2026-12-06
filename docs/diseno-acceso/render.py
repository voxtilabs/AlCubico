"""Render the two AL3 reference artboards. Requires Pillow and Liberation fonts."""
from math import cos, radians, sin
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont


OUT = Path(__file__).resolve().parent
S = 3
PAPER, DARK, BLUE = '#f7f4ed', '#181c25', '#293fc8'
INK, MUTED = '#232731', '#60636b'
FONT = '/usr/share/fonts/liberation-sans-fonts/LiberationSans-{}.ttf'


def screen(register):
    im = Image.new('RGB', (660*S, 418*S), PAPER)
    d = ImageDraw.Draw(im)

    def box(x, y, w, h, fill, radius=0, outline=None):
        d.rounded_rectangle(tuple(round(v*S) for v in (x,y,x+w,y+h)),
                            radius=round(radius*S), fill=fill, outline=outline, width=2)

    def text(x, y, label, size, color, bold=False, anchor='ls'):
        font = ImageFont.truetype(FONT.format('Bold' if bold else 'Regular'), round(size*S))
        d.text((round(x*S), round(y*S)), label, font=font, fill=color, anchor=anchor)

    def line(points, color, width=.6):
        d.line([(round(x*S),round(y*S)) for x,y in points], color, width=max(1,round(width*S)))

    box(322, 0, 338, 418, DARK)
    box(33, 19, 46, 24, BLUE, 1.3)
    text(56, 31, 'AL3', 13, '#faf9f4', True, 'mm')
    text(85, 35, 'Al C\u00fabico', 8.5, INK, True)

    y = 131 if not register else 138
    title = 'Crear cuenta' if register else 'Iniciar sesi\u00f3n'
    text(60,y+15,title,18,INK,True)
    subtitle = 'Registra tus datos de acceso.' if register else 'Ingresa a tu espacio de trabajo.'
    text(60,y+30,subtitle,6.3,MUTED)

    def field(top, label, placeholder, password=False):
        text(60,top,label,6.8,INK,True)
        box(60,top+5,214,19,'#faf8f3',2,'#dad8d0')
        text(67,top+17,placeholder,6.5,'#74777b')
        if password:
            x, cy=263,top+14
            line([(x-4,cy),(x-2,cy-1.8),(x,cy-2.2),(x+2,cy-1.8),(x+4,cy),
                  (x+2,cy+1.8),(x,cy+2.2),(x-2,cy+1.8),(x-4,cy)],MUTED)
            d.ellipse(((x-1)*S,(cy-1)*S,(x+1)*S,(cy+1)*S),fill=MUTED)

    if register:
        field(165,'Nombre completo','Tu nombre')
        field(205,'Correo electr\u00f3nico','nombre@empresa.cl')
        field(245,'Contrase\u00f1a','Crea una contrase\u00f1a',True)
        button=294
    else:
        field(180,'Correo electr\u00f3nico','nombre@empresa.cl')
        field(221,'Contrase\u00f1a','\u2022'*8,True)
        text(274,265,'\u00bfOlvidaste tu contrase\u00f1a?',6.2,MUTED,anchor='rs')
        button=275
    box(60,button,214,24,BLUE,2)
    text(167,button+12,title,7.4,'#ffffff',True,'mm')
    text(165,button+37,'\u00bfYa tienes cuenta?' if register else '\u00bfNo tienes cuenta?',6.3,MUTED,anchor='rs')
    text(168,button+37,'Iniciar sesi\u00f3n' if register else 'Crear cuenta',6.3,BLUE,True)

    text(367,96,'Desde',33,'#f7f6ef',True)
    text(367,132,'la lente.',33,'#f7f6ef',True)
    text(367,155,'Una mirada a cada lectura de agua.',7.2,'#afb4bb')
    text(367,166,'Al C\u00fabico / Gesti\u00f3n h\u00eddrica',6.7,'#9ea5ae')
    line([(352,205),(630,205)],'#323843',.6)

    cx,cy=499,269
    def polar(r,deg):
        a=radians(deg); return cx+r*cos(a),cy+r*sin(a)
    for r,c in [(47,'#373e49'),(42,'#4b535c'),(39,'#2d3540'),(32,'#4f5760'),(24,'#4a5058'),(12,'#3a424d')]:
        d.ellipse(tuple(round(v*S) for v in (cx-r,cy-r,cx+r,cy+r)),outline=c,width=2)
    for a in range(0,360,6):
        line([polar(42,a),polar(46 if a%30==0 else 43.7,a)],'#677078' if a%30==0 else '#434c54')
    for a in range(0,360,60):
        line([polar(32,a),polar(22,a+42),polar(22,a+102)],'#737a7e',.85)
    line([polar(5,0),polar(5,180)],'#707980'); line([polar(5,90),polar(5,270)],'#707980')
    text(352,340,'AL3  /  SISTEMA DE LECTURA',5,'#818995',True)
    text(352,349,'\u00d3PTICA DEL AGUA',4.8,'#717986')
    return im


if __name__ == '__main__':
    boards=[screen(False), screen(True)]
    for name, im in zip(('inicio-de-sesion','registro'),boards): im.save(OUT/(name+'.png'),optimize=True)
    sheet=Image.new('RGB',(boards[0].width,(418*2+28)*S),'#ffffff')
    for n,im in enumerate(boards): sheet.paste(im,(0,n*(418+28)*S))
    sheet.save(OUT/'acceso-completo.png',optimize=True)
