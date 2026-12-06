#!/usr/bin/env python3
"""Run interactively as the AlCubico receiver owner. Validate before activation."""
import getpass
import os
from pathlib import Path
import runpy
import sys
import tempfile
import urllib.error


def main():
    if not sys.stdin.isatty() or not sys.stderr.isatty():
        raise SystemExit('Se requiere una terminal interactiva.')
    root=Path(__file__).resolve().parent
    if root.stat().st_uid!=os.geteuid() or root.stat().st_mode & 0o077:
        raise SystemExit('Ejecutar como propietario del directorio privado del receptor.')
    ai=runpy.run_path(str(root/'ai_reply.py'))
    key=getpass.getpass('Clave OpenAI dedicada a AlCubico (oculta): ').strip()
    if not key.startswith('sk-') or len(key)>1024 or not key.isascii():raise SystemExit('Clave inválida; no se cambió el servicio.')
    try:
        text=ai['generate'](key,['En los datos de prueba, ¿cuál es el total del documento?'],{'linked':True,'facts':{'documentos_ultimos_6':[{'periodo':'2026-01','total_clp':17239,'pago':'unpaid'}]}})
        digits=''.join(c for c in text if c.isdigit())
        if '17239' not in digits:raise ValueError('failed synthetic check')
    except urllib.error.HTTPError as err:raise SystemExit('OpenAI HTTP '+str(err.code)+'. No se cambió la credencial.') from None
    except Exception:raise SystemExit('No se pudo validar la respuesta del modelo. No se cambió la credencial.') from None
    target=root/'openai.key'
    fd,name=tempfile.mkstemp(prefix='.key-',dir=root)
    try:
        os.fchmod(fd,0o600)
        with os.fdopen(fd,'w') as f:f.write(key+'\n');f.flush();os.fsync(f.fileno())
        os.replace(name,target)
    finally:
        if os.path.exists(name): os.unlink(name)
    print('GPT-5.4 mini verificado y activo para nuevos mensajes. No requiere reinicio.')

if __name__=='__main__':main()
