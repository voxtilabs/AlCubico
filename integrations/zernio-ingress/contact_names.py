"""Fill labels only for conversations already recorded by the signed receiver.

Requires its service env. No outbound messages, bindings, or client records.
An exact platform message ID ties a provider-sourced name to the right inbox row.
"""
import json
import os
from pathlib import Path
import runpy
import sqlite3
import urllib.parse as url
import urllib.request as http
import urllib.error as errors
from datetime import datetime


def backfill(db, account, get, clean):
    rows=db.execute("SELECT chat,max(at) AS at FROM inbox WHERE direct=1 AND direction='incoming' GROUP BY chat ORDER BY at DESC LIMIT 100").fetchall()
    saved=missing=0
    for chat,_ in rows:
        ids={v[0] for v in db.execute("SELECT mid FROM inbox WHERE chat=? AND direct=1 AND direction='incoming' ORDER BY created DESC LIMIT 60",(chat,))}
        candidates=[chat]+[v[0] for v in db.execute('SELECT rest_chat FROM chat_alias WHERE account=? AND webhook_chat=? UNION SELECT rest_chat FROM previous_chat_route WHERE account=? AND webhook_chat=?',(account,chat,account,chat))]
        found=False
        for cid in dict.fromkeys(candidates):
            try: messages=get('inbox/conversations/'+url.quote(cid,safe='')+'/messages?'+url.urlencode({'accountId':account,'limit':60,'sortOrder':'desc'})).get('messages',[])
            except errors.HTTPError as e:
                if e.code==404:continue
                raise
            for m in messages:
                if m.get('platform')!='whatsapp' or m.get('direction')!='incoming' or m.get('accountId')!=account or m.get('conversationId')!=cid or m.get('id') not in ids:continue
                name=clean(m.get('senderName'))
                if not name:continue
                at=datetime.fromisoformat((m.get('sentAt') or m['createdAt']).replace('Z','+00:00')).timestamp()
                with db:db.execute('INSERT INTO contact_labels VALUES (?,?,?) ON CONFLICT(chat) DO UPDATE SET display_name=excluded.display_name,source_at=excluded.source_at WHERE excluded.source_at>=contact_labels.source_at',(chat,name,at))
                found=True;break
            if found:break
        if found:saved+=1
        else:missing+=1
    return saved,missing

if __name__=='__main__':
    cfg=os.environ; key=cfg['WHATSAPP_ZERNIO_API_KEY'];account=cfg['WHATSAPP_ZERNIO_ACCOUNT_ID'];clean=runpy.run_path(str(Path(__file__).resolve().with_name('receiver.py')))['display_name']
    class NoRedirect(http.HTTPRedirectHandler):
        def redirect_request(self,*args):return None
    op=http.build_opener(http.ProxyHandler({}),NoRedirect());
    def get(path):
        with op.open(http.Request('https://zernio.com/api/v1/'+path,headers={'Authorization':'Bearer '+key}),timeout=7) as r:
            data=r.read(2097153)
            if len(data)>2097152:raise ValueError('response too large')
            return json.loads(data)
    with sqlite3.connect(cfg['INGRESS_DB'],timeout=2) as db:
        saved,missing=backfill(db,account,get,clean); print('Nombre confirmado:',saved,'Sin nombre confirmado:',missing)
