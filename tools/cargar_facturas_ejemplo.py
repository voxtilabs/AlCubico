#!/usr/bin/env python3
"""Emit SQL for the generated synthetic fixtures only. Does not connect to any database."""
import argparse
import base64
import json
from datetime import date
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=Path)
    args = parser.parse_args()
    root = args.directory.resolve()
    raw = json.loads((root/'cuenta.json').read_text())
    if raw.get('synthetic') is not True:
        parser.error('Solo se admiten datos sintéticos.')
    account = raw['account']; bills = raw['bills']
    if not (account['accountId'].startswith('WX-8') and len(account['accountId']) == 9 and account['accountId'][3:].isdigit() and len(bills) == 6):
        parser.error('Cuenta de ejemplo inválida.')
    for b in bills:
        month = date.fromisoformat(b['period']+'-01').strftime('%Y-%m')
        file = root/(month+'.pdf')
        if b['pdf'] != file.name or file.is_symlink() or not file.is_file() or file.stat().st_size > 5242880:
            parser.error('Archivo de factura inválido.')
        pdf = file.read_bytes()
        if not pdf.startswith(b'%PDF-'):
            parser.error('PDF inválido.')
        b['content'] = base64.b64encode(pdf).decode('ascii')
    payload = base64.b64encode(json.dumps(raw).encode()).decode('ascii')
    print(r'''\set ON_ERROR_STOP on
BEGIN;
CREATE TEMP TABLE sample_acct (d jsonb) ON COMMIT DROP;''')
    print("INSERT INTO sample_acct VALUES(convert_from(decode('"+payload+"','base64'),'UTF8')::jsonb);")
    print('''-- Deliberately fail if the target account already exists; never attach sample files to a real account.
INSERT INTO accounts (account_id,name,address,meter,tariff)
SELECT d#>>'{account,accountId}',d#>>'{account,name}',concat(d#>>'{account,address}',', ',d#>>'{account,comuna}'),d#>>'{account,meter}',d#>>'{account,tariff}' FROM sample_acct;
INSERT INTO client_bills(id,account_id,kind,folio,period,due_date,service_amount_clp,total_clp,payment_status,pdf)
SELECT (b->>'id')::uuid,d#>>'{account,accountId}',b->>'kind',b->>'folio',(b->>'period'||'-01')::date,(b->>'dueDate')::date,(b->>'serviceAmountClp')::bigint,(b->>'totalClp')::bigint,b->>'paymentStatus',decode(b->>'content','base64')
FROM sample_acct CROSS JOIN LATERAL jsonb_array_elements(d->'bills') b;
INSERT INTO readings(reading_id,account_id,taken_at,value,unit,legible)
SELECT 'R-'||replace(b->>'period','-','')||'-'||right(d#>>'{account,accountId}',6),d#>>'{account,accountId}',(b->>'end'||'T14:00:00Z')::timestamptz,(b->>'current')::integer,'m3',true
FROM sample_acct CROSS JOIN LATERAL jsonb_array_elements(d->'bills') b;
INSERT INTO cases(case_id,account_id,subject,subject_key,status,billing_blocked,opened_at)
SELECT 'C-202611-'||right(d#>>'{account,accountId}',6), d#>>'{account,accountId}', 'Consulta de consumo', 'consulta-de-consumo', 'resolved',false,'2026-11-18T13:00:00Z' FROM sample_acct;
COMMIT;''')

if __name__=='__main__': main()
