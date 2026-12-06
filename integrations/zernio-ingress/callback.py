"""Outbound Voxia call requests asked for over WhatsApp. Stdlib only.

The request id Voxia returns is NOT the call id: only a real call UUID
counts as a placed call. Anything else is uncertain or failed, never
an implied success.
"""
import json
import re
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request

POLL_SECONDS = 1.5
POLL_TIMEOUT = 25.0
UUID = re.compile(r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\Z', re.I)
CHILE_PHONE = re.compile(r'\+56[2-9]\d{8}\Z')
PRE_CALL = ('scheduled', 'preparing', 'queued')
NON_TERMINAL = ('scheduled', 'preparing', 'queued', 'active')
MAX_CHARS = 160


def fold(text):
    return ''.join(c for c in unicodedata.normalize('NFD', text.casefold()) if not unicodedata.combining(c))


_GREETING = r'(?:(?:hola|buenas|estimad[oa]s?|buenos dias|buenas tardes|buenas noches)\s*)?'
_PLEASE = r'(?:(?:por favor|porfavor|porfa|xfavor|de favor)\s*)?'
_CALL = (r'(?:me\s+(?:puedes|podrias|podria|pueden|podrian|harias|harian|haces|hacen)\s+(?:llamar|marcar|contactar)\b'
         r'|(?:puedes|podrias|podria|pueden|podrian|harian)\s+(?:llamar|marcar)(?:me|nos)\b'
         r'|(?:llame|llama|marque|marca)(?:me|nme)\b'
         r'|(?:quiero|quisiera|necesito|queria)\s+(?:que\s+)?(?:me\s+|nos\s+)?(?:los\s+|les\s+|te\s+|lo\s+)?(?:llamen|llame|llamara)\b'
         r'|(?:quiero|quisiera|necesito)\s+(?:una\s+)?llamada\b)')
_TAIL = (r'(?:(?:\s+(?:ahora|mismo|ya|hoy|manana|de manana|por la manana|tarde|por la tarde|noche|por la noche'
         r'|mas tarde|mas rato|cuando puedan|cuando pueda|lo antes posible|urgentemente|rapido'
         r'|por favor|porfavor|porfa|xfavor|de favor|gracias))*)?')
REQUEST = re.compile(_GREETING + _PLEASE + _CALL + _TAIL)
REFUSAL = re.compile(r'\b(?:no|nunca|jamas|ni)\b')


def intent(text):
    """A whole short message that asks to be called, nothing else."""
    if not isinstance(text, str) or not text.strip() or len(text.strip()) > MAX_CHARS:
        return None
    flat = ' '.join(re.sub(r'[,;:!¡¿?]', ' ', fold(text)).split())
    if REFUSAL.search(flat):
        return None
    return 'call' if REQUEST.fullmatch(flat) else None


def _opener():
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *args): return None
    return urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())


def _read(response, limit):
    raw = response.read(limit + 1)
    if len(raw) > limit:
        raise ValueError('response_too_large')
    return json.loads(raw)


def post_json(url, obj, headers, limit=262144):
    req = urllib.request.Request(url, data=json.dumps(obj).encode(),
                                 headers={'Content-Type': 'application/json', **headers})
    with _opener().open(req, timeout=10) as r:
        return _read(r, limit)


def get_json(url, headers, limit=262144):
    req = urllib.request.Request(url, headers=dict(headers))
    with _opener().open(req, timeout=10) as r:
        return _read(r, limit)


def _calls_url(base, agent):
    return base.rstrip('/') + '/api/v1/agents/' + urllib.parse.quote(str(agent), safe='') + '/calls'


def request_call(base, agent, key, idempotency, phone, name, context, lead_id, metadata,
                 *, post=None, get=None, sleep=time.sleep, clock=time.monotonic):
    """POST the call, then poll until a real call UUID shows up or the state leaves the queue.

    Returns {'state':'placed','request':..,'call':..}, {'state':'failed','reason':..}
    or {'state':'uncertain','request':..}. Never 'placed' without a call id.
    """
    post = post or post_json
    get = get or get_json
    phone = str(phone or '')
    name = str(name or '')
    if not CHILE_PHONE.fullmatch(phone):
        return {'state': 'failed', 'reason': 'invalid_phone'}
    if not (2 <= len(name) <= 100 and any(ch.isalpha() for ch in name)):
        return {'state': 'failed', 'reason': 'invalid_name'}
    body = {'phone_number': phone, 'name': name, 'lead_context': str(context or '')[:1500],
            'contact_authorized': True, 'lead_id': str(lead_id or '')[:500],
            'metadata': {str(k): str(v)[:500] for k, v in (metadata or {}).items()}}
    headers = {'Authorization': 'Bearer ' + key, 'Idempotency-Key': str(idempotency)[:100]}
    try:
        answer = post(_calls_url(base, agent), body, headers)
    except urllib.error.HTTPError as e:
        # A provider rejection: the request was not accepted.
        return {'state': 'failed', 'reason': 'http_%d' % e.code}
    except Exception:
        # A timeout or network fault is ambiguous: never re-ask.
        return {'state': 'uncertain', 'request': ''}
    if not isinstance(answer, dict) or not isinstance(answer.get('id'), str) or not answer['id']:
        return {'state': 'uncertain', 'request': ''}
    request_id = answer['id']
    status_url = _calls_url(base, agent) + '/' + urllib.parse.quote(request_id, safe='')
    deadline = clock() + POLL_TIMEOUT
    while True:
        try:
            status = get(status_url, headers)
        except Exception:
            return {'state': 'uncertain', 'request': request_id}
        if isinstance(status, dict):
            call = status.get('call_id')
            state = status.get('status')
            if isinstance(call, str) and UUID.fullmatch(call):
                return {'state': 'placed', 'request': request_id, 'call': call}
            if isinstance(state, str) and state not in PRE_CALL:
                if state == 'failed':
                    reason = status.get('error')
                    return {'state': 'failed', 'reason': str(reason)[:200] if isinstance(reason, str) and reason else 'failed'}
                # Terminal or live without a real call id: cannot confirm.
                return {'state': 'uncertain', 'request': request_id}
        if clock() >= deadline:
            return {'state': 'uncertain', 'request': request_id}
        sleep(POLL_SECONDS)


def follow(base, agent, key, request, *, get=None):
    """Terminal state of an already requested call, without raising on network faults."""
    get = get or get_json
    if not isinstance(request, str) or not request:
        return {'done': False}
    try:
        status = get(_calls_url(base, agent) + '/' + urllib.parse.quote(request, safe=''),
                     {'Authorization': 'Bearer ' + key})
    except Exception:
        return {'done': False}
    if not isinstance(status, dict):
        return {'done': False}
    state = status.get('status')
    if not isinstance(state, str) or state in NON_TERMINAL:
        return {'done': False}
    call = status.get('call_id')
    return {'done': True, 'status': state, 'call': call if isinstance(call, str) else ''}
