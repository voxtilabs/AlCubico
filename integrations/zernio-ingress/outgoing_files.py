"""Send requested account evidence directly as a binary inbox attachment."""
import base64
import hashlib
import json
import re
import secrets
import unicodedata
import urllib.parse
import urllib.request

LIMIT = 5 * 1024 * 1024


def intent(text):
    text = ''.join(c for c in unicodedata.normalize('NFD', text.casefold()) if not unicodedata.combining(c)).strip(' ?!¿¡.\n')
    m = re.fullmatch(r'(?:(?:hola[, ]+)?(?:por favor[, ]+)?(?:me (?:puedes |podrias )?(?:mandar|enviar|mostrar)|(?:manda|envia|muestra)(?:me)?|quiero(?: ver)?|necesito(?: ver)?)\s+)?(?:(?:una?|la|el|mi|ultima?|la ultima)\s+)*(foto|captura|imagen|informe|reporte)(?: (?:de(?:l| mi)? |del )(?:medidor|consumo|cuenta|suministro))?(?: en pdf)?(?:[, ]+por favor)?', text)
    return ('photo' if m[1] in ('foto','captura','imagen') else 'report') if m else None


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
