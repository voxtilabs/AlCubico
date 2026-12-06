"""Send requested account evidence directly as a binary inbox attachment."""
import base64
import datetime
import hashlib
import json
import re
import secrets
import unicodedata
import urllib.parse
import urllib.request
from zoneinfo import ZoneInfo

LIMIT = 5 * 1024 * 1024


MONTHS = dict(enero=1, febrero=2, marzo=3, abril=4, mayo=5, junio=6, julio=7, agosto=8, septiembre=9, setiembre=9, octubre=10, noviembre=11, diciembre=12)
MONTH_NAMES = ['', 'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']
KINDS = {'foto': 'photo', 'captura': 'photo', 'imagen': 'photo', 'informe': 'report', 'reporte': 'report', 'boleta': 'bill', 'factura': 'bill'}
OFFICE = 'https://al3.voxtilabs.cl/demo-alcubico/#/cliente'


def fold(text):
    return ''.join(c for c in unicodedata.normalize('NFD', text.casefold()) if not unicodedata.combining(c))


def bill_period(text, now=None):
    m = re.search(r'\b(?:de[l]?\s+)?(' + '|'.join(MONTHS) + r')\b(?![^.]*20\d\d)', fold(text))
    if not m: return None
    now = now or datetime.datetime.now(ZoneInfo('America/Santiago'))
    year = now.year if MONTHS[m[1]] <= now.month else now.year - 1
    return f'{year}-{MONTHS[m[1]]:02d}'


def month_name(period):
    return MONTH_NAMES[int(period[5:7])]


VERB = (r'(?:y\s+)?(?:me\s+|nos\s+)?(?:(?:puedes|podrias|podria|puede|pueden|podrian)\s+)?'
        r'(?:(?:mandar|enviar|mostrar|pasar|dar)(?:me|nos)?|mandas|envias|pasas|muestras|mandan|envian|pasan'
        r'|(?:manda|envia|muestra|pasa|da)(?:me|nos|le)?|dame)'
        r'|(?:quiero|quisiera|necesito|queria)(?:\s+(?:ver|tener|recibir))?|puedo\s+(?:ver|tener|obtener|recibir)|me\s+llego')
NOUN = r'(foto|captura|imagen|informe|reporte|boleta|factura|cuenta\s+del?\s+agua)'
MONTH_WORDS = '|'.join(MONTHS)
SUFFIX = (r'(?:\s+(?:en\s+)?(?:pdf|del?\s+(?:medidor|consumo|cuenta|suministro|agua)|de\s+(?:' + MONTH_WORDS + r')(?:\s+de\s+20\d\d)?'
          r'|impaga|impago|vencida|pagada|del\s+mes|de\s+este\s+mes|reciente|actual|nueva))*')
POLITE = r'(?:por\s+favor|porfavor|porfa|xfavor|plis|please|gracias)'
GREETING = r'(?:hola|buenas|buenos\s+dias|buenas\s+tardes|buenas\s+noches|estimados?|ola)'
REQUEST = re.compile(r'(?:' + GREETING + r'\s+)*(?:' + POLITE + r'\s+)?(?:(?:' + VERB + r')\s+)?(?:y\s+)?'
                     r'(?:(?:un|una|la|el|mi|mis|las|los|ultima|ultimo|nuevamente|otra\s+vez)\s+)*' + NOUN + r's?' + SUFFIX
                     + r'(?:\s+' + POLITE + r')*')
KIND_OF = {'foto': 'photo', 'captura': 'photo', 'imagen': 'photo', 'informe': 'report', 'reporte': 'report', 'boleta': 'bill', 'factura': 'bill'}


def _one(text):
    flat = ' '.join(re.sub(r'[¿?¡!.,;:()"«»]', ' ', fold(text)).split())
    if not flat or len(flat) > 120:
        return None
    # Refusals and requests to talk to someone go to the assistant, never to an attachment.
    if re.search(r'\b(?:no|nunca|sin|ni)\b', flat) or re.search(r'\b(?:llam|telefono|aud[iu]o|humano|persona|ejecutivo)\w*', flat):
        return None
    m = REQUEST.fullmatch(flat)
    if not m:
        return None
    noun = m[1].split()[0]
    return 'bill' if noun == 'cuenta' else KIND_OF[noun]


def intent(text, parts=None):
    """Kind of file a short WhatsApp request asks for. `parts` are the separate messages of a burst."""
    if parts:
        # The newest message decides; a greeting sent first must not hide the request.
        kinds = [_one(part) for part in parts]
        if any(re.search(r'\b(?:no|nunca|ni)\b|\bllam\w*', ' '.join(fold(part).split())) for part in parts):
            return None
        return kinds[-1] or _one(' '.join(parts))
    return _one(text)


def money(value):
    return f'CLP {value:,}'.replace(',', '.') if type(value) is int else 'Monto sin registro'


def bill_caption(bill, prefix=''):
    month = bill.get('periodo') or ''
    try: name = MONTH_NAMES[int(month[5:7])] + (' ' + month[:4] if month[:4] else '')
    except (ValueError, IndexError): name = month
    total = money(bill.get('total_clp')); status = {'paid': 'Pagada', 'unpaid': 'Impaga'}.get(bill.get('pago'), 'Pago por confirmar')
    due = (bill.get('vencimiento') or '')[8:10] + '/' + (bill.get('vencimiento') or '')[5:7] + '/' + (bill.get('vencimiento') or '')[:4]
    return (prefix + f"Boleta de {name} · {bill.get('folio', '')}\n{total} · {status}" + (f", vence el {due}" if due.count('/') == 2 else '')).strip()


def document(value):
    raw = base64.b64decode(value['content'], validate=True)
    if not 0 < len(raw) <= LIMIT or not raw.startswith(b'%PDF-'): raise ValueError('invalid_document')
    return 'boleta.pdf', 'application/pdf', raw


def report(facts):
    case = facts['caso']['folio']
    if not re.fullmatch(r'C-\d{6}-\d{6}',case): raise ValueError('invalid_case')
    lines = ['AlCubico | Informe de cuenta', 'Caso: '+case, '', 'Ultimos documentos registrados']
    for d in (facts.get('documentos_ultimos_6') or [])[:6]:
        amount = d.get('total_clp'); status={'paid':'Pagada','unpaid':'Impaga'}.get(d.get('pago'),'Pago por confirmar')
        total = f'CLP {amount:,}'.replace(',','.') if type(amount) is int else 'Monto sin registro'
        lines.append(f"{d.get('periodo','')}  {d.get('folio','')}  {total}  {status}")
    if len(lines)==4: lines.append('Sin documentos registrados.')
    lines += ['', 'Ultimas lecturas registradas']
    readings=(facts.get('lecturas_ultimas_3') or [])[:3]
    for r in readings:
        value=r.get('m3');label=f'{value} m3' if r.get('legible') is True and type(value) in (int,float) else 'Sin lectura confirmada'
        lines.append(str(r.get('fecha',''))[:10]+'   '+label)
    if not readings: lines.append('Sin lecturas registradas.')
    lines += ['', 'Resumen informativo. No es una boleta ni un comprobante de pago.']
    def literal(s):return re.sub(r'([\\()])',r'\\\1',re.sub(r'[\x00-\x1f\x7f]',' ',s[:105])).encode('latin1','replace')
    stream=b'BT /F1 11 Tf 16 TL 45 790 Td '+b' T* '.join(b'('+literal(s)+b') Tj' for s in lines)+b' ET'
    objects=[b'<< /Type /Catalog /Pages 2 0 R >>',b'<< /Type /Pages /Kids [3 0 R] /Count 1 >>',b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',b'<< /Length '+str(len(stream)).encode()+b' >>\nstream\n'+stream+b'\nendstream']
    pdf=bytearray(b'%PDF-1.4\n'); offsets=[0]
    for i,obj in enumerate(objects,1): offsets.append(len(pdf));pdf.extend(f'{i} 0 obj\n'.encode()+obj+b'\nendobj\n')
    xref=len(pdf);pdf.extend(b'xref\n0 6\n0000000000 65535 f \n'+b''.join(f'{o:010d} 00000 n \n'.encode() for o in offsets[1:])+f'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n'.encode());return bytes(pdf)


def photo(value):
    mime=value['mime'];raw=base64.b64decode(value['content'],validate=True)
    if not 0<len(raw)<=LIMIT:raise ValueError('invalid_size')
    if mime=='image/jpeg' and raw.startswith(b'\xff\xd8\xff'):return ('medidor.jpg',mime,raw)
    if mime=='image/png' and raw.startswith(b'\x89PNG\r\n\x1a\n'):return ('medidor.png',mime,raw)
    raise ValueError('invalid_photo')


def fetch(url, headers, limit):
    req=urllib.request.Request(url,headers=headers)
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self,*args):return None
    with urllib.request.build_opener(urllib.request.ProxyHandler({}),NoRedirect()).open(req,timeout=15) as r:
        raw=r.read(limit+1)
        if len(raw)>limit:raise ValueError('response_too_large')
        return raw


def telemetry_photo(url, token):
    """Latest validated capture of the pilot meter, from the telemetry service's own summary."""
    headers={'Authorization':'Bearer '+token}
    summary=json.loads(fetch(url+'/api/telemetria/contexto/WX-000001',headers,262144))
    photos=[x for x in (summary.get('fotosValidadas') or []) if isinstance(x,dict)] if summary.get('accountId') in (None,'WX-000001') else []
    if not photos:return None
    latest=max(photos,key=lambda x:x.get('fecha') or '')
    ident=latest.get('id') or ''
    if not re.fullmatch(r'[a-f0-9]{32}',ident):return None
    raw=fetch(url+'/api/telemetria/captura/'+ident+'.jpg',headers,LIMIT)
    if not raw.startswith(b'\xff\xd8\xff'):return None
    try:
        moment=datetime.datetime.fromisoformat(latest['fecha'].replace('Z','+00:00')).astimezone(ZoneInfo('America/Santiago'))
        taken=f"{moment.day} {MONTH_NAMES[moment.month]} {moment.year} a las {moment.hour:%02d}:{moment.minute:%02d}"
    except (KeyError,ValueError,TypeError):taken='captura reciente'
    return ('medidor.jpg','image/jpeg',raw),taken


def send(account,chat,key,event,caption,attachment):
    filename,mime,blob=attachment; boundary=secrets.token_hex(32);parts=[]
    for name,value in [('accountId',account),('message',caption)]:
        parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n'.encode()+value.encode()+b'\r\n')
    parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="attachment"; filename="{filename}"\r\nContent-Type: {mime}\r\n\r\n'.encode()+blob+f'\r\n--{boundary}--\r\n'.encode())
    if not chat or chat in ('.','..'):raise ValueError('invalid_chat')
    url='https://zernio.com/api/v1/inbox/conversations/'+urllib.parse.quote(chat,safe='')+'/messages'
    req=urllib.request.Request(url,data=b''.join(parts),headers={'Content-Type':'multipart/form-data; boundary='+boundary,'Authorization':'Bearer '+key,'Idempotency-Key':hashlib.sha256(('al3-file:'+event).encode()).hexdigest()})
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self,*args):return None
    with urllib.request.build_opener(urllib.request.ProxyHandler({}),NoRedirect()).open(req,timeout=15) as r:return json.loads(r.read(262144))
