import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import { migrationFiles } from '../worker/src/test-support/test-db.ts';
import { sha256Hex } from '../worker/src/platform/http.ts';
import { storage } from './storage.mjs';

test('serve existing accounts, sessions, saves, feeds and news after migration', async t => {
  const dir = mkdtempSync(tmpdir() + '/aster-');
  t.after(() => rmSync(dir, { recursive: true }));
  const path = dir + '/aster.db';
  assert.throws(() => storage(path));
  const db = new DatabaseSync(path);
  db.exec('CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY,name TEXT); CREATE TABLE aster_kv(key TEXT PRIMARY KEY,value TEXT,expires INTEGER)');
  for (const file of migrationFiles().slice(0, -1)) {
    db.exec(readFileSync('migrations/' + file, 'utf8'));
    db.prepare('INSERT INTO d1_migrations(name) VALUES(?)').run(file);
  }
  db.exec("INSERT INTO users VALUES('id','sub','Reader',NULL,1)");
  db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(await sha256Hex('test'), 'id', 1, Date.now()+60000);
  db.exec("INSERT INTO article_state(user_id,article_link,archived_at,updated_at) VALUES('id','https://example.org/saved',1,1)");
  db.prepare("UPDATE article_state SET archived_item=?").run(JSON.stringify({source:"example",title:"saved",date:"2026-12-19"}));
  db.close();
  const store = storage(path);
  await store.FEEDS.put('reads-json','[]');
  assert.deepEqual(await store.FEEDS.get('reads-json','json'), []);
  await store.FEEDS.put('expired','old',{expirationTtl:-5});
  assert.equal(await store.FEEDS.get('expired'), null);
  await assert.rejects(store.DB.batch([
    store.DB.prepare('DELETE FROM article_state'), store.DB.prepare('INSERT INTO missing VALUES(1)'),
  ]));
  assert.equal(store.db.prepare('SELECT count(*) n FROM article_state').get().n, 1);
  store.db.close();
  Object.assign(process.env, { ASTER_DB:path, GOOGLE_CLIENT_ID:'test', GOOGLE_CLIENT_SECRET:'test',
    CLOUDFLARE_ACCOUNT_ID:'0'.repeat(32), WORKERS_AI_TOKEN:'test' });
  const { handle } = await import('./server.mjs');
  for (const url of ['/', '/api/me', '/api/news', '/api/social/stories', '/reads.json', '/auth/login']) {
    const req = Object.assign(Readable.from([]), { url, method:'GET', headers:{ cookie:'__Host-session=test' } });
    let status, body;
    await handle(req, { setHeader(){}, writeHead(code){ status=code; return this; }, end(data){ body=String(data); } });
    assert.equal(status, url === '/auth/login' ? 302 : 200, url);
    if (url === '/api/me') {
      assert.equal(JSON.parse(body).user.name, 'Reader');
      assert.match(body, /example.org\/saved/);
    }
  }
  await assert.rejects(fetch('https://127.0.0.1/'), error => error.cause?.message === 'Only public HTTPS domains supported');
});
