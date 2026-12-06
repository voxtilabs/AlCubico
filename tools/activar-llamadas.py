#!/usr/bin/env python3
"""Turn on WhatsApp-requested Voxia calls on the AlCubico demo server.

Run as jen on the server (stdin): ssh ... 'python3 -I -' < tools/activar-llamadas.py
Voxia needs an enabled outbound trunk for the AlCubico organization. Without one this
changes nothing and says so. With one it enables the agent call API on that trunk,
issues a credential for the WhatsApp service, restarts that service and the portal
(the portal keeps sessions in memory, so open sessions sign in again), then checks the
credential against Voxia. Prints no credential.
"""
import json, os, pathlib, re, subprocess, sys, time, urllib.error, urllib.request

HOME = pathlib.Path.home(); ROOT = HOME / 'alcubico-omni'; SERVICE = ROOT / 'zernio-ingress/service.env'
NAMES = ('VOXIA_CALLBACK_ENABLED', 'VOXIA_API_URL', 'VOXIA_AGENT_ID', 'VOXIA_API_KEY')

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args): return None

PROVISION = r'''
import hashlib,json,secrets,sys,time
sys.path.insert(0,'/app')
from app import db,external_api,trunk_routing
tid,aid,preferred=sys.argv[-3:]
with db.connect() as con:trunks=trunk_routing.available(tid,con)
if not trunks:print(json.dumps({'error':'sin_troncal'}));sys.exit(3)
trunk=next((t for t in trunks if 'trunk-'+t['id']==preferred),trunks[0])  # el punto SIP se llama trunk-<id>
config=external_api.save_config(tid,aid,external_api.Config(enabled=True,trunk_id=trunk['id']))
user=db.one("SELECT * FROM users WHERE (tenant_id=? OR tenant_id IS NULL) AND role='owner' ORDER BY (tenant_id IS NOT NULL) DESC, created LIMIT 1",(tid,))
if not user:print(json.dumps({'error':'sin_propietario'}));sys.exit(4)
ident=db.uid();token='vx2_'+ident[:8]+'_'+secrets.token_urlsafe(32);expires=time.time()+90*86400
db.execute('INSERT INTO agent_api_keys VALUES(?,?,?,?,?,?,?,?,?,NULL,NULL)',(ident,aid,tid,user['id'],'WhatsApp AlCubico',hashlib.sha256(token.encode()).hexdigest(),token[:17],time.time(),expires))
db.audit(user,tid,'agent.api.key.create',ident)
print(json.dumps({'token':token,'trunk':trunk['id'],'trunks':[t['id'] for t in trunks],'max_call_seconds':config['max_call_seconds']}))
'''

def main():
    if os.geteuid() != ROOT.stat().st_uid: raise RuntimeError('ejecutar_como_dueno_de_la_instalacion')
    env = dict(re.findall(r'^([A-Z][A-Z0-9_]+)=(.*)$', (ROOT / 'omni.env').read_text(), re.M))
    value = lambda key: env.get(key, '').strip().strip('"\'')
    tenant, agent, trunk = value('SIP_VOXIA_TENANT'), value('SIP_VOXIA_AGENT'), value('SIP_VOXIA_TRUNK')
    if not all(re.fullmatch(r'[a-zA-Z0-9_-]{1,100}', item) for item in (tenant, agent, trunk)): raise RuntimeError('alcubico_sip_sin_configurar')
    result = subprocess.run(['docker', 'exec', 'al3-voxia-hub', 'python', '-I', '-c', PROVISION, '-', tenant, agent, trunk], capture_output=True, text=True)
    if result.returncode:
        reason = next((json.loads(line).get('error') for line in result.stdout.splitlines() if line.startswith('{')), None) or (result.stderr.strip().splitlines() or ['sin_detalle'])[-1][:120]
        raise RuntimeError('voxia_' + str(reason or 'no_respondio'))
    issued = json.loads(result.stdout.strip().splitlines()[-1])
    if 'trunk-' + str(issued.get('trunk')) != trunk: raise RuntimeError('troncal_distinta_a_la_del_importador_' + str(issued.get('trunk')))
    voxia_api_url = value('SIP_VOXIA_API_URL') or 'https://al3.voxtilabs.cl'
    settings = {'VOXIA_CALLBACK_ENABLED': '1', 'VOXIA_API_URL': voxia_api_url, 'VOXIA_AGENT_ID': agent, 'VOXIA_API_KEY': issued['token']}
    text = SERVICE.read_text() if SERVICE.exists() else ''
    kept = [line for line in text.splitlines() if line.split('=', 1)[0] not in NAMES]
    fd = os.open(SERVICE.with_name('.service.env.next'), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w') as stream:
        stream.write('\n'.join(kept + [key + '=' + settings[key] for key in NAMES]) + '\n'); stream.flush(); os.fsync(stream.fileno())
    os.replace(SERVICE.with_name('.service.env.next'), SERVICE)
    subprocess.run(['sudo', '-n', 'systemctl', 'restart', 'alcubico-zernio-ingress', 'alcubico-omni', 'alcubico-omni-sync'], check=True)
    time.sleep(3)
    request = urllib.request.Request(settings['VOXIA_API_URL'] + '/api/v1/agents/' + agent, headers={'Authorization': 'Bearer ' + issued['token']})
    try:
        with urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect()).open(request, timeout=12) as response:
            capabilities = json.loads(response.read(100000)); code = response.status
    except urllib.error.HTTPError as error:
        code, capabilities = error.code, {}
    if code != 200 or capabilities.get('id') != agent: raise RuntimeError('voxia_no_reconoce_la_credencial_http_' + str(code))
    for unit in ('alcubico-zernio-ingress', 'alcubico-omni', 'alcubico-omni-sync'):
        if subprocess.run(['systemctl', 'is-active', '-q', unit]).returncode: raise RuntimeError('unidad_caida_' + unit)
    print('Llamadas por WhatsApp activadas: API de Voxia habilitada con la troncal', 'trunk-' + issued['trunk'], '| credencial aceptada (HTTP 200) |', 'tope de llamada', issued['max_call_seconds'], 's')
    print('El portal se reinició: las sesiones abiertas vuelven a iniciar sesión')

try: main()
except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
    sys.exit('No se completó: ' + (str(error) if isinstance(error, RuntimeError) else type(error).__name__))
