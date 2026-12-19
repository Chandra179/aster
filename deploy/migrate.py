"""One-shot copy from a quiescent Cloudflare deployment. Never modifies Cloudflare."""
import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import time
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen

D1 = '/d1/database/f59a3590-d52b-4f11-93af-4b969c0224f0'
KV = '/storage/kv/namespaces/e4e812a74d65486abfaa76400d2b8f57'
HOME = Path.home()
DATA = HOME / '.local/share/aster'


def api(path, payload=None, raw=False):
    account = os.environ['CLOUDFLARE_ACCOUNT_ID']
    request = Request('https://api.cloudflare.com/client/v4/accounts/' + account + path,
                      data=None if payload is None else json.dumps(payload).encode(),
                      headers={'Authorization': 'Bearer ' + os.environ['CLOUDFLARE_API_TOKEN'],
                               'Content-Type': 'application/json'})
    with urlopen(request, timeout=90) as response:
        if raw:
            return response.read().decode()
        body = json.load(response)
    if not body['success']:
        raise RuntimeError('Cloudflare request unsuccessful')
    return body


def export_sql():
    args = {'output_format': 'polling'}
    for _ in range(150):
        status = api(D1 + '/export', args)['result']
        if status['status'] == 'complete':
            url = status['result']['signed_url']
            if not url.startswith('https://'):
                raise ValueError('Invalid download URL')
            with urlopen(url, timeout=180) as response:
                return response.read().decode()
        if status.get('error') or status['status'] == 'error':
            raise RuntimeError('D1 export failed')
        args['current_bookmark'] = status['at_bookmark']
        time.sleep(2)
    raise TimeoutError('D1 export timed out')


def keys():
    cursor = ''
    while True:
        page = api(KV + '/keys?' + urlencode({'cursor': cursor, 'limit': 1000}))
        yield from page['result']
        cursor = page['result_info'].get('cursor')
        if not cursor:
            break


def query(sql):
    return api(D1 + '/query', {'sql': sql})['result'][0]['results']


def verify(db):
    if db.execute('PRAGMA integrity_check').fetchall() != [('ok',)] or db.execute('PRAGMA foreign_key_check').fetchone():
        raise ValueError('SQLite integrity check failed')
    tables = """SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'
                AND name NOT LIKE '_cf_%' AND name != 'aster_kv' ORDER BY name"""
    names = [row[0] for row in db.execute(tables)]
    if [row['name'] for row in query(tables)] != names or not {'users','article_state','sessions','news_posts','d1_migrations'} <= set(names):
        raise ValueError('Table inventory mismatch')
    history = [r[0] for r in db.execute('SELECT name FROM d1_migrations ORDER BY id')]
    files = sorted(p.name for p in Path('migrations').glob('*.sql'))
    if not history or history != files[:len(history)]:
        raise ValueError('Migration history mismatch')
    for table in names:
        sql = 'SELECT COUNT(*) AS n FROM "' + table.replace('"','""') + '"'
        count = db.execute(sql).fetchone()[0]
        if count != query(sql)[0]['n']:
            raise ValueError('Row count mismatch for ' + table)
        print(table, count)


def migrate():
    os.umask(0o077)
    DATA.mkdir(parents=True, exist_ok=True)
    target = DATA / 'aster.db'
    if target.exists():
        raise FileExistsError('Refusing to overwrite an existing database')
    with tempfile.TemporaryDirectory(dir=DATA) as folder:
        path = Path(folder) / 'copy.db'
        db = sqlite3.connect(path)
        try:
            db.executescript(export_sql())
            db.execute('CREATE TABLE aster_kv (key TEXT PRIMARY KEY,value TEXT NOT NULL,expires INTEGER)')
            inventory = list(keys())
            for entry in inventory:
                name = entry['name']
                value = api(KV + '/values/' + quote(name, safe=''), raw=True)
                db.execute('INSERT INTO aster_kv VALUES(?,?,?)', (name, value, entry.get('expiration')))
                time.sleep(0.25)
            if sorted(e['name'] for e in inventory) != sorted(e['name'] for e in keys()):
                raise ValueError('KV changed during copy')
            if not db.execute("SELECT 1 FROM aster_kv WHERE key='aggregate' AND length(value)>0").fetchone():
                raise ValueError('Missing aggregate feed')
            db.commit()
            verify(db)
            print('Verified KV entries', len(inventory))
            db.execute('PRAGMA journal_mode=DELETE')
        finally:
            db.close()
        os.link(path, target)


if __name__ == '__main__':
    if sys.argv[1:] != ['--writers-stopped']:
        sys.exit('Stop Worker requests and triggers first, then use --writers-stopped')
    migrate()
