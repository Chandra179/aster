import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleDigest, serveDigest } from './digest.ts';
import { fakeD1, skip } from './test-db.ts';
import { READS_KEY, type Env } from './ingest.ts';
import { sha256Hex } from './http.ts';
import type { Source } from '../../src/lib/feeds.ts';

const ORIGIN = 'https://site.example';
const NOW = new Date('2026-11-04T10:00:00Z');
const list: Source[] = [
  { name: 'Eng', siteUrl: 'https://e.example', feedUrl: 'https://e.example/f' },
  { name: 'Paper', siteUrl: 'https://p.example', feedUrl: 'https://p.example/f', kind: 'Research' },
];
const ctx = { waitUntil: () => undefined };
const noEdge = { match: async () => undefined, put: async () => undefined };

function setup(posts: object[] = []) {
  const { db, d1 } = fakeD1();
  db.exec("INSERT INTO users (id, google_sub, created_at) VALUES ('u1', 'g1', 1), ('u2', 'g2', 1)");
  const insertSession = (user: string, token: string) => sha256Hex(token).then((h) => db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, 1, ?)').run(h, user, NOW.getTime() + 1e9));
  const kv = { get: async (k: string) => (k === READS_KEY ? JSON.stringify({ items: posts, sources: [] }) : null) };
  const env = { DB: d1, FEEDS: kv, SITE_URL: ORIGIN, GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 's' } as unknown as Env;
  return { db, env, insertSession };
}
const call = (env: Env, method: string, cookie: string, body?: unknown) =>
  handleDigest(new Request(`${ORIGIN}/api/digest`, { method, headers: { 'content-type': 'application/json', cookie }, body: body === undefined ? undefined : JSON.stringify(body) }), env, NOW.getTime());
const feed = (env: Env, token: string) => serveDigest(new Request(`${ORIGIN}/digest/${token}.xml`), env, ctx, list, noEdge, NOW);

test('signed out is refused; first save makes the address; later saves keep it; reset changes it', { skip }, async () => {
  const { env, insertSession } = setup();
  await insertSession('u1', 'tok1');
  assert.equal((await call(env, 'GET', '')).status, 401);
  const first = (await (await call(env, 'GET', '__Host-session=tok1')).json()) as { url: string | null; settings: { cadence: string } };
  assert.equal(first.url, null, 'reading makes nothing');
  assert.equal(first.settings.cadence, 'daily');
  const saved = (await (await call(env, 'POST', '__Host-session=tok1', { cadence: 'weekly' })).json()) as { url: string; settings: { cadence: string; news: boolean } };
  assert.match(saved.url, /^https:\/\/site\.example\/digest\/[A-Za-z0-9_-]{16,}\.xml$/);
  assert.equal(saved.settings.cadence, 'weekly');
  assert.equal(saved.settings.news, true, 'unnamed fields keep their value');
  const again = (await (await call(env, 'POST', '__Host-session=tok1', { news: false })).json()) as { url: string; settings: { cadence: string } };
  assert.equal(again.url, saved.url);
  assert.equal(again.settings.cadence, 'weekly');
  const reset = (await (await call(env, 'POST', '__Host-session=tok1', { reset: true })).json()) as { url: string };
  assert.notEqual(reset.url, saved.url);
  assert.equal((await feed(env, saved.url.split('/').pop()!.replace('.xml', ''))).status, 404, 'the old address stops working');
});

test('bad bodies and cross-site posts are refused', { skip }, async () => {
  const { env, insertSession } = setup();
  await insertSession('u1', 'tok1');
  assert.equal((await call(env, 'POST', '__Host-session=tok1', { cadence: 'hourly' })).status, 400);
  const cross = new Request(`${ORIGIN}/api/digest`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: '__Host-session=tok1', origin: 'https://evil.example' }, body: '{}' });
  assert.equal((await handleDigest(cross, env, NOW.getTime())).status, 403);
  assert.equal((await call(env, 'DELETE', '__Host-session=tok1')).status, 405);
});

test('the feed lists yesterday\'s Tech posts that match followed words, and nothing else', { skip }, async () => {
  const posts = [
    { source: 'Eng', title: 'Rust in production', link: 'https://e.example/1', date: '2026-11-03T08:00:00Z', summary: '' },
    { source: 'Eng', title: 'Trusted types', link: 'https://e.example/2', date: '2026-11-03T09:00:00Z', summary: 'not the language' },
    { source: 'Eng', title: 'Rust today', link: 'https://e.example/3', date: '2026-11-04T01:00:00Z', summary: '' },
    { source: 'Eng', title: 'Rust last week', link: 'https://e.example/4', date: '2026-10-20T01:00:00Z', summary: '' },
    { source: 'Paper', title: 'Rust paper', link: 'https://p.example/1', date: '2026-11-03T08:00:00Z', summary: '' },
  ];
  const { db, env, insertSession } = setup(posts);
  await insertSession('u1', 'tok1');
  db.exec("INSERT INTO muted_sources (user_id, source, muted, updated_at) VALUES ('u1', 'follow:rust', 1, 1), ('u1', 'word:spam', 1, 1), ('u1', 'follow:go', 0, 1)");
  const { url } = (await (await call(env, 'POST', '__Host-session=tok1', { news: false })).json()) as { url: string };
  const res = await feed(env, url.split('/').pop()!.replace('.xml', ''));
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type')!, /rss\+xml/);
  assert.equal(res.headers.get('x-robots-tag'), 'noindex');
  const xml = await res.text();
  assert.match(xml, /Aster digest · Tue 3 Nov/);
  assert.match(xml, /aster-digest-d-2026-11-03/);
  assert.match(xml, /Rust in production/);
  assert.match(xml, /matched “rust”/);
  for (const out of ['Trusted types', 'Rust today', 'Rust last week', 'Rust paper']) assert.doesNotMatch(xml, new RegExp(out));
});

test('every post of a followed blog is listed, with a note that it is a followed blog', { skip }, async () => {
  const posts = [
    { source: 'Eng', title: 'Nothing about words', link: 'https://e.example/9', date: '2026-11-03T08:00:00Z', summary: '' },
    { source: 'Other', title: 'Not followed', link: 'https://o.example/9', date: '2026-11-03T08:00:00Z', summary: '' },
  ];
  const { db, env, insertSession } = setup(posts);
  await insertSession('u1', '__tok');
  db.exec("INSERT INTO muted_sources (user_id, source, muted, updated_at) VALUES ('u1', 'fblog:Eng', 1, 1)");
  const body = (await (await call(env, 'GET', '__Host-session=__tok')).json()) as { blogs: string[] };
  assert.deepEqual(body.blogs, ['Eng']);
  const { url } = (await (await call(env, 'POST', '__Host-session=__tok', { news: false })).json()) as { url: string };
  const xml = await (await feed(env, url.split('/').pop()!.replace('.xml', ''))).text();
  assert.match(xml, /Nothing about words/);
  assert.match(xml, /a blog you follow/);
  assert.doesNotMatch(xml, /Not followed/);
});

test('the digest lists lane posts, a few outlets at a time, and shows no item when empty', { skip }, async () => {
  const { db, env, insertSession } = setup();
  await insertSession('u1', 'tok1');
  const ins = db.prepare("INSERT INTO news_posts (link, outlet, section, lane, title, date) VALUES (?, ?, 'World', ?, ?, ?)");
  ins.run('https://n.example/1', 'Outlet A', 'news', 'Story one', '2026-11-03T20:00:00.000Z');
  ins.run('https://n.example/2', 'Outlet B', 'news', 'Story two', '2026-11-03T10:00:00.000Z');
  ins.run('https://n.example/3', 'Outlet A', 'news', 'Today only', '2026-11-04T05:00:00.000Z');
  ins.run('https://n.example/4', 'Outlet C', 'environment', 'Hidden lane', '2026-11-03T10:00:00.000Z');
  const { url } = (await (await call(env, 'POST', '__Host-session=tok1', { words: false })).json()) as { url: string };
  const token = url.split('/').pop()!.replace('.xml', '');
  const xml = await (await feed(env, token)).text();
  assert.match(xml, /Story one/);
  assert.match(xml, /Story two/);
  assert.doesNotMatch(xml, /Today only|Hidden lane/);
  await call(env, 'POST', '__Host-session=tok1', { news: false });
  assert.doesNotMatch(await (await feed(env, token)).text(), /<item>/);
});

test('a malformed or unknown address is a 404 that is not stored', { skip }, async () => {
  const { env } = setup();
  for (const t of ['short', 'x'.repeat(16), '../etc/passwd']) {
    const res = await feed(env, t);
    assert.equal(res.status, 404);
    assert.equal(res.headers.get('cache-control'), 'no-store');
  }
});

test('a weekly digest with the briefing on carries the stored briefing; a daily one does not', { skip }, async () => {
  const { db, env, insertSession } = setup();
  await insertSession('u1', '__tok');
  const themes = [{ name: 'Long context', text: 'Posts report faster attention.', posts: [{ source: 'Paper', title: 'Sparse attention', link: 'https://r.example/1' }] }];
  db.prepare("INSERT INTO briefings (week_key, themes, model, created_at) VALUES ('w-2026-10-26', ?, '@cf/meta/llama-3.2-3b-instruct|b1', 1)").run(JSON.stringify(themes));
  const saved = (await (await call(env, 'POST', '__Host-session=__tok', { cadence: 'weekly', words: false, briefing: true })).json()) as { url: string; settings: { briefing: boolean } };
  assert.equal(saved.settings.briefing, true);
  const token = saved.url.split('/').pop()!.replace('.xml', '');
  const xml = await (await feed(env, token)).text();
  assert.match(xml, /Research briefing/);
  assert.match(xml, /Long context/);
  assert.match(xml, /Sparse attention/);
  assert.match(xml, /w-2026-10-26/);
  await call(env, 'POST', '__Host-session=__tok', { cadence: 'daily' });
  assert.doesNotMatch(await (await feed(env, token)).text(), /Research briefing/);
});
