"""Direct ElevenLabs TTS adapter; audio only, no remote conversation state."""
import base64
import json
import os
from types import SimpleNamespace
from urllib.parse import urlencode
import aiohttp
import msgpack
from .provider_routing import ProviderError

DEFAULT_VOICE_ID = os.getenv('ELEVENLABS_VOICE_ID', 'SPPCg7z5uiSdY6Iwyb6p')
DEFAULT_MODEL_ID = os.getenv('ELEVENLABS_MODEL_ID', 'eleven_flash_v2_5')


def elevenlabs_config(agent, route):
    return {
        'voice_id': (route.voice_id if route and route.voice_id else '') or DEFAULT_VOICE_ID,
        'model_id': (route.model if route and route.model else '') or DEFAULT_MODEL_ID,
        'output_format': 'pcm_8000',
        'speed': max(0.7, min(1.2, float(agent.get('voice_speed', 1.0) or 1.0))),
    }


def elevenlabs_socket_url(agent, route):
    cfg = elevenlabs_config(agent, route)
    return (
        f"wss://api.elevenlabs.io/v1/text-to-speech/{cfg['voice_id']}/stream-input?"
        + urlencode({
            'model_id': cfg['model_id'],
            'output_format': cfg['output_format'],
            'inactivity_timeout': 30,
            'language_code': 'es',
        })
    )


def elevenlabs_http_url(agent, route):
    cfg = elevenlabs_config(agent, route)
    return (
        f"https://api.elevenlabs.io/v1/text-to-speech/{cfg['voice_id']}/stream?"
        + urlencode({'output_format': cfg['output_format']})
    )


class ElevenLabsSocket:
    """One utterance per cancellable PULSAR socket using ElevenLabs WebSocket stream-input."""

    def __init__(self, ws, agent, route):
        self.ws = ws
        self.agent = agent
        self.route = route
        self.pending = b''

    async def send_bytes(self, raw):
        item = msgpack.unpackb(raw, raw=False)
        event = item['event']
        if event == 'start':
            cfg = elevenlabs_config(self.agent, self.route)
            await self.ws.send_json({
                'text': ' ',
                'voice_settings': {
                    'stability': 0.45,
                    'similarity_boost': 0.78,
                    'speed': cfg['speed'],
                },
                'xi_api_key': self.route.key,
            })
            return
        if event == 'text':
            text = item.get('text') or ''
            if text:
                await self.ws.send_json({'text': text, 'try_trigger_generation': True})
            return
        if event == 'flush':
            await self.ws.send_json({'text': '', 'flush': True})
            return
        if event == 'close':
            await self.ws.send_json({'text': ''})
            return
        raise ProviderError('elevenlabs_invalid_client_event')

    async def close(self):
        await self.ws.close()

    def __aiter__(self):
        return self.messages()

    async def messages(self):
        async for message in self.ws:
            if message.type != aiohttp.WSMsgType.TEXT:
                raise ProviderError('elevenlabs_socket_protocol_error')
            try:
                item = json.loads(message.data)
            except (ValueError, TypeError) as error:
                raise ProviderError('elevenlabs_invalid_event') from error
            if item.get('error'):
                raise ProviderError('elevenlabs_stream_error')
            audio_b64 = item.get('audio')
            if audio_b64:
                try:
                    chunk = base64.b64decode(audio_b64, validate=True)
                except (ValueError, TypeError) as error:
                    raise ProviderError('elevenlabs_invalid_audio') from error
                raw = self.pending + chunk
                if raw.startswith(b'RIFF'):
                    raise ProviderError('elevenlabs_pcm_format_mismatch')
                size = len(raw) // 2 * 2
                self.pending = raw[size:]
                if size:
                    yield self.frame({'event': 'audio', 'audio': raw[:size]})
            if item.get('isFinal'):
                if self.pending:
                    raise ProviderError('elevenlabs_incomplete_pcm_sample')
                yield self.frame({'event': 'finish'})
                return
        raise ProviderError('elevenlabs_truncated_stream')

    @staticmethod
    def frame(item):
        return SimpleNamespace(
            type=aiohttp.WSMsgType.BINARY,
            data=msgpack.packb(item, use_bin_type=True),
        )
