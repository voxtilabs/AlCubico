#!/usr/bin/env python3
"""Provision client administration for the Operations account on the AlCubico demo server.

Run as jen on the server (stdin): ssh ... 'python3 -I -' < tools/activar-usuarios.py
Self-hosted Supabase Auth signs its anon and service_role keys with the same JWT secret,
so the administrative credential is issued from the instance's own secret: the anon key,
existing users and sessions are left untouched. Prints no credential.
"""
import base64, hashlib, hmac, json, os, pathlib, subprocess, sys, time, urllib.error, urllib.request

HOME = pathlib.Path.home(); ROOT = HOME / 'alcubico-omni'
DROP = '/etc/systemd/system/alcubico-omni.service.d/usuarios.conf'
ENV = ROOT / 'users-admin.env'
AUTH = 'http://127.0.0.1:9917'; APP = 'http://127.0.0.1:5185'; ORIGIN = 'https://al3.voxtilabs.cl'
OPERATIONS = 'operaciones@alcubico.example'; CLIENT = 'cliente@alcubico.example'

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args): return None

def http(url, method='GET', body=None, headers=None):
    request = urllib.request.Request(url, data=json.dumps(body).encode() if body is not None else None, method=method,
                                     headers={'Content-Type': 'application/json', **(headers or {})})
    try:
        with urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect()).open(request, timeout=12) as response:
            return response.status, response.headers, response.read(2_000_000)
    except urllib.error.HTTPError as error:
        return error.code, error.headers, error.read(200_000)

def sudo(*args, data=None):
    subprocess.run(['sudo', '-n', *args], input=data, check=True, stdout=subprocess.DEVNULL)

def mint(secret):
    encode = lambda raw: base64.urlsafe_b64encode(raw).rstrip(b'=').decode()
    now = int(time.time()); header = encode(b'{"alg":"HS256","typ":"JWT"}')
    payload = encode(json.dumps({'role': 'service_role', 'iss': 'supabase', 'iat': now, 'exp': now + 5 * 365 * 86400}, separators=(',', ':')).encode())
    return '.'.join([header, payload, encode(hmac.new(secret.encode(), f'{header}.{payload}'.encode(), hashlib.sha256).digest())])

def main():
    if os.geteuid() != ROOT.stat().st_uid: raise RuntimeError('ejecutar_como_dueno_de_la_instalacion')
    secret = next((v.strip().strip('"\'') for k, _, v in (line.partition('=') for line in (HOME / 'alcubico-identity/.env').read_text().splitlines()) if k.strip() == 'JWT_SECRET'), '')
    if not secret: raise RuntimeError('sin_secreto_jwt')
    token = mint(secret); headers = {'apikey': token, 'Authorization': 'Bearer ' + token}
    installed = ENV.exists() and os.path.exists(DROP)
    if installed:
        saved = dict(line.split('=', 1) for line in ENV.read_text().splitlines() if '=' in line).get('ALCUBICO_AUTH_ADMIN_KEY', '')
        code, _, _ = http(AUTH + '/admin/users?page=1&per_page=1', headers={'apikey': saved, 'Authorization': 'Bearer ' + saved})
        if code != 200: raise RuntimeError('credencial_instalada_no_valida')
        print('La credencial ya estaba instalada y Supabase Auth la sigue aceptando')
    else:
        code, _, _ = http(AUTH + '/admin/users?page=1&per_page=1', headers=headers)
        if code != 200: raise RuntimeError('credencial_rechazada_' + str(code))
        fd = os.open(ENV, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, 'w') as stream:
            stream.write('ALCUBICO_USER_ADMIN=1\nALCUBICO_AUTH_ADMIN_KEY=' + token + '\n'); stream.flush(); os.fsync(stream.fileno())
        sudo('install', '-D', '-m', '0644', '/dev/stdin', DROP, data=('[Service]\nEnvironmentFile=' + str(ENV) + '\n').encode())
        sudo('systemctl', 'daemon-reload'); sudo('systemctl', 'restart', 'alcubico-omni')
        for _ in range(30):
            try:
                if http(APP + '/api/auth/me')[0] in (200, 401): break
            except OSError:
                pass
            time.sleep(0.5)
        else:
            sudo('rm', '--', DROP); ENV.unlink(); sudo('systemctl', 'daemon-reload'); raise RuntimeError('servicio_no_responde_configuracion_retirada')
        print('Credencial de administración emitida, instalada y aceptada por Supabase Auth; el portal se reinició (las sesiones abiertas vuelven a iniciar)')
    code, _, raw = http(AUTH + '/admin/users?page=1&per_page=100', headers=headers)
    users = json.loads(raw).get('users', []) if code == 200 else []
    if len(users) >= 100: raise RuntimeError('demasiadas_cuentas_busqueda_manual')
    target = next((user for user in users if (user.get('email') or '').lower() == OPERATIONS), None)
    if not target: raise RuntimeError('cuenta_operaciones_no_encontrada')
    app = target.get('app_metadata') or {}; scope = dict(app.get('alcubico') or {})
    if scope.get('role') != 'admin' or scope.get('disabled') is True: raise RuntimeError('cuenta_operaciones_no_es_admin_activa')
    if scope.get('manage_users') is not True:
        scope['manage_users'] = True
        code, _, raw = http(AUTH + '/admin/users/' + target['id'], 'PUT', {'app_metadata': {**app, 'alcubico': scope}}, headers)
        saved = (json.loads(raw).get('app_metadata') or {}).get('alcubico', {}) if code == 200 else {}
        if saved.get('manage_users') is not True: raise RuntimeError('permiso_no_confirmado')
    print('Permisos de Operaciones:', {key: scope.get(key) for key in ('role', 'manage_users', 'disabled')})
    passwords = {user.get('email'): user.get('password') for user in json.loads((HOME / 'alcubico-identity/demo-users.json').read_text()) if isinstance(user, dict)}
    for label, email, expected in (('Operaciones', OPERATIONS, 200), ('Cliente', CLIENT, 403)):
        code, answer, _ = http(APP + '/api/auth/login', 'POST', {'email': email, 'password': passwords.get(email)}, {'Origin': ORIGIN})
        if code != 200: print(label, 'no pudo iniciar sesión: HTTP', code); continue
        cookie = (answer.get('Set-Cookie') or '').split(';')[0]
        code, _, raw = http(APP + '/api/admin/usuarios', headers={'Cookie': cookie})
        listing = len(json.loads(raw).get('users', [])) if code == 200 and isinstance(json.loads(raw), dict) else 0
        print(f'{label}: Usuarios responde HTTP {code} (se esperaba {expected})' + (f' con {listing} accesos de cliente' if code == 200 else ''))
        if code != expected: raise RuntimeError('verificacion_fallida_' + label.lower())

try: main()
except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
    sys.exit('No se completó: ' + (str(error) if isinstance(error, RuntimeError) else type(error).__name__))
