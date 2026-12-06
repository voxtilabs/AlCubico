"""Bounded local transcription of WhatsApp OGG/Opus voice notes."""
import json
import math
import os
from pathlib import Path
import re
import subprocess
import tempfile
import urllib.parse as url
import urllib.request as http

MAX_BYTES = 8 * 1024 * 1024
MAX_SECONDS = 60

def media_id(value):
    if not isinstance(value,str) or len(value)>2048:return None
    try:u=url.urlsplit(value)
    except ValueError:return None
    # REST may return an origin-relative media path. download_media always rebuilds the official URL.
    if not ((u.scheme=='https' and u.netloc=='zernio.com') or (not u.scheme and not u.netloc and value.startswith('/api/v1/whatsapp/media/'))) or u.fragment:return None
    match=re.fullmatch(r'/api/v1/whatsapp/media/([A-Za-z0-9_-]{1,180})',u.path)
    return match[1] if match else None

def download_media(ident,account,key):
    if not re.fullmatch('[A-Za-z0-9_-]{1,180}',ident):raise ValueError('media_id')
    class NoRedirect(http.HTTPRedirectHandler):
        def redirect_request(self,*_):return None
    req=http.Request('https://zernio.com/api/v1/whatsapp/media/'+ident+'?'+url.urlencode({'accountId':account}),headers={'Authorization':'Bearer '+key})
    with http.build_opener(http.ProxyHandler({}),NoRedirect()).open(req,timeout=12) as resp:
        buf=resp.read(MAX_BYTES+1)
    if not 0<len(buf)<=MAX_BYTES:raise ValueError('size_limit')
    return buf

def download(ident,account,key):
    buf=download_media(ident,account,key)
    if not buf.startswith(b'OggS'): raise ValueError('unsupported_audio')
    return buf

def runner(tmp, model=None):
    base=['/usr/bin/bwrap','--unshare-all','--die-with-parent','--new-session','--cap-drop','ALL','--ro-bind','/usr','/usr','--symlink','usr/lib','/lib','--symlink','usr/lib64','/lib64','--dev','/dev','--proc','/proc','--tmpfs','/tmp','--bind',tmp,'/job']
    if model:base+=['--ro-bind',model,'/model']
    base+=['--chdir','/job','--clearenv','--setenv','PATH','/usr/bin','--','/usr/bin/prlimit','--cpu=300','--as=3221225472','--fsize=20000000','--']
    def run(cmd,seconds):
        with tempfile.TemporaryFile() as out:
            subprocess.run(base+cmd,check=True,timeout=seconds,stdin=subprocess.DEVNULL,stdout=out,stderr=subprocess.DEVNULL,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
            out.seek(0);s=out.read(32769)
            return s[:32768].decode(errors='replace').strip()
    return run

def transcribe(buf,model):
    if not 4<len(buf)<=MAX_BYTES or not buf.startswith(b'OggS'):raise ValueError('unsupported_audio')
    if not Path(model).is_file() or not Path(model).is_absolute():raise ValueError('model_unavailable')
    with tempfile.TemporaryDirectory(prefix='alcubico-voice-') as tmp:
        (Path(tmp)/'in.ogg').write_bytes(buf)
        run=runner(tmp,model)
        d=float(run(['/usr/bin/ffprobe','-v','error','-protocol_whitelist','file,pipe','-f','ogg','-show_entries','format=duration','-of','default=nw=1:nk=1','/job/in.ogg'],8))
        if not math.isfinite(d) or not 0<d<=MAX_SECONDS:raise ValueError('duration_limit')
        run(['/usr/bin/ffmpeg','-nostdin','-v','error','-protocol_whitelist','file,pipe','-f','ogg','-i','/job/in.ogg','-t',str(MAX_SECONDS),'-vn','-ac','1','-ar','16000','/job/voice.wav'],20)
        s=run(['/usr/bin/whisper-cli','-np','-nt','-t','3','-l','es','-m','/model','-f','/job/voice.wav'],240)
        if not s or len(s)>3500:raise ValueError('transcript_unavailable')
        return ' '.join(s.split())


def extract(buf,kind):
    if not 0<len(buf)<=MAX_BYTES:raise ValueError('size_limit')
    is_webp=buf[:4]==b'RIFF' and buf[8:12]==b'WEBP'
    if kind=='sticker':
        return 'Sticker recibido · No se interpreta su significado.' if is_webp else 'Sticker no reconocido.'
    pdf=buf.startswith(b'%PDF-'); image=buf.startswith((bytes.fromhex('89504e470d0a1a0a'),bytes.fromhex('ffd8ff'))) or is_webp
    if kind=='video':return 'Video recibido · No se interpreta su contenido.'
    if not pdf and not image:
        if kind not in ('file','document'):raise ValueError('unsupported')
        t=buf.decode('utf-8-sig');
        if not t.strip() or any(ord(c)<32 and c not in '\r\n\t' for c in t):raise ValueError('unsupported')
        return 'Documento de texto: '+t[:3000]
    with tempfile.TemporaryDirectory(prefix='alcubico-read-') as tmp:
        root=Path(tmp);(root/'input').write_bytes(buf);run=runner(tmp)
        if pdf:
            t=run(['/usr/bin/pdftotext','-f','1','-l','8','-enc','UTF-8','/job/input','-'],20)
            if t.strip():return 'PDF (texto de las primeras 8 páginas): '+' '.join(t.split())[:3000]
            run(['/usr/bin/pdftoppm','-f','1','-l','2','-scale-to','1600','-png','/job/input','/job/p'],40)
            images= ['/job/'+p.name for p in sorted(root.glob('p-*.png'))[:2]]
        elif is_webp:
            run(['/usr/bin/ffmpeg','-nostdin','-v','error','-protocol_whitelist','file,pipe','-i','/job/input','-frames:v','1','-vf','scale=1600:1600:force_original_aspect_ratio=decrease','/job/p.png'],20);images=['/job/p.png']
        else:images=['/job/input']
        t=' '.join(run(['/usr/bin/tesseract',i,'stdout','-l','spa','--psm','6'],45) for i in images).strip()
        if not t:return 'No se reconoció texto en '+('el PDF escaneado.' if pdf else 'la imagen.')
        return ('PDF escaneado (OCR de las primeras 2 páginas): ' if pdf else 'Imagen (texto reconocido por OCR): ')+' '.join(t.split())[:3000]


def preview_jpeg(buf):
    if not 8 <= len(buf) <= MAX_BYTES:raise ValueError('size_limit')
    if buf.startswith(bytes.fromhex('ffd8ff')):fmt='jpeg_pipe'
    elif buf.startswith(bytes.fromhex('89504e470d0a1a0a')):fmt='png_pipe'
    elif buf[:4]==b'RIFF' and buf[8:12]==b'WEBP':fmt='webp_pipe'
    else:raise ValueError('unsupported_image')
    with tempfile.TemporaryDirectory(prefix='alcubico-preview-') as tmp:
        root=Path(tmp);(root/'input').write_bytes(buf)
        runner(tmp)(['/usr/bin/ffmpeg','-nostdin','-v','error','-protocol_whitelist','file,pipe','-max_pixels','24000000','-f',fmt,'-i','/job/input','-frames:v','1','-vf',"scale='min(1280,iw)':'min(1280,ih)':force_original_aspect_ratio=decrease",'-map_metadata','-1','-q:v','5','/job/preview.jpg'],22)
        file=root/'preview.jpg'
        if not 3<file.stat().st_size<=1024*1024:raise ValueError('preview_limit')
        result=file.read_bytes()
        if not result.startswith(bytes.fromhex('ffd8ff')):raise ValueError('preview_invalid')
        return result
