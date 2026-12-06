#!/usr/bin/env python3
"""Enable AlCubico client administration using an already-issued GoTrue admin credential."""
import getpass
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request

ACCOUNT = 'operaciones@alcubico.example'
AUTH = 'http://127.0.0.1:9917'
ROOT = pathlib.Path('/home/jen/alcubico-omni')
DROP = '/etc/systemd/system/alcubico-omni.service.d/usuarios.conf'
ENV = ROOT / 'users-admin.env'

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args): return None

def api(key, path, body=None):
    req=urllib.request.Request(AUTH+path,method='PUT' if body is not None else 'GET',data=json.dumps(body).encode() if body is not None else None,headers={'Authorization':'Bearer '+key,'apikey':key,'Content-Type':'application/json'})
    with urllib.request.build_opener(urllib.request.ProxyHandler({}),NoRedirect()).open(req,timeout=6) as resp: return json.load(resp)

def target(key):
    for page in range(1,101):
        users=api(key,f'/admin/users?page={page}&per_page=50')['users']
        for user in users:
            if user.get('email','').lower()==ACCOUNT:
                app=user.get('app_metadata',{}).get('alcubico',{})
                if app.get('role')!='admin' or app.get('disabled') is True:raise ValueError('La identidad no es una cuenta administrativa activa.')
                return user
        if len(users)<50: break
    raise ValueError('No se encontró la cuenta administrativa indicada.')

def sudo(*args, data=None):
    subprocess.run(['sudo','-n',*args],input=data,check=True,stdout=subprocess.DEVNULL)

def main():
    if not sys.stdin.isatty() or not sys.stderr.isatty(): raise ValueError('Se requiere una terminal interactiva.')
    if ROOT.stat().st_uid!=os.geteuid(): raise ValueError('Ejecutar como propietario de la instalación.')
    if ENV.exists() or ENV.is_symlink() or pathlib.Path(DROP).exists():raise ValueError('Ya hay una configuración. No se sobrescribió.')
    key=getpass.getpass('Credencial de administración ya emitida para Supabase Auth de AlCubico: ').strip()
    if not 32<=len(key)<=4096 or not all(c.isascii() and (c.isalnum() or c in '._-') for c in key):raise ValueError('Formato de credencial no admitido.')
    user=target(key); ident=user['id'];import uuid
    if str(uuid.UUID(ident))!=ident:raise ValueError('ID de cuenta inesperado.')
    previous=user['app_metadata']; meta={**previous,'alcubico':{**previous['alcubico'],'manage_users':True}}
    # Verify before making any changes that this is the expected deployment.
    effective=subprocess.check_output(['systemctl','show','alcubico-omni','-p','WorkingDirectory','--value'],text=True).strip()
    if not effective or not (pathlib.Path(effective).resolve()==ROOT.resolve() or pathlib.Path(effective).resolve().is_relative_to((ROOT/'releases').resolve())):raise ValueError('Unidad inesperada; no se cambió nada.')
    fd,tmp=tempfile.mkstemp(dir=ROOT,prefix='.users-admin-');installed=False;drop_installed=False
    try:
        with os.fdopen(fd,'w') as f:
            os.fchmod(f.fileno(),0o600);f.write('ALCUBICO_USER_ADMIN=1\nALCUBICO_AUTH_ADMIN_KEY='+key+'\n');f.flush();os.fsync(f.fileno())
        os.link(tmp,ENV);installed=True
        sudo('install','-D','-m','0644','/dev/stdin',DROP,data=('[Service]\nEnvironmentFile='+str(ENV)+'\n').encode());drop_installed=True
        sudo('systemctl','daemon-reload');sudo('systemctl','restart','alcubico-omni')
        # Restart invalidates in-memory sessions before granting access.
        updated=api(key,'/admin/users/'+ident,{'app_metadata':meta})
        if updated.get('id')!=ident or updated.get('app_metadata',{}).get('alcubico',{}).get('manage_users') is not True:raise ValueError('No se confirmó el permiso.')
        print('Permiso confirmado. Inicia sesión como Operaciones y abre Usuarios.')
    except BaseException:
        if drop_installed:sudo('rm','--',DROP)
        if installed:ENV.unlink(missing_ok=True)
        if drop_installed:sudo('systemctl','daemon-reload');sudo('systemctl','restart','alcubico-omni')
        raise
    finally:pathlib.Path(tmp).unlink(missing_ok=True)
if __name__=='__main__':
    try:main()
    except urllib.error.HTTPError as e:sys.exit('Supabase devolvió HTTP '+str(e.code)+'. No se confirmó la activación.')
    except (OSError,ValueError,subprocess.SubprocessError) as e:sys.exit('No se completó la activación: '+(str(e) if isinstance(e,ValueError) else type(e).__name__))
