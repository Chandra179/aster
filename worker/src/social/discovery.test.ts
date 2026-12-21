import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fakeD1, skip } from '../test-support/test-db.ts';
import { collect, copied, discussions, fillFeed, serveSocial, topics } from './discovery.ts';
import type { Env } from '../env.ts';
import { hour, config } from '../../../src/lib/social/social.ts';

const now = Date.UTC(2026, 11, 12, 12);
const post = (i: number, text = 'Banjir Jakarta Selatan, jalan ditutup ' + i, age = 0) => ({
  uri: 'at://did:plc:user' + i + '/app.bsky.feed.post/123',
  author: { handle: 'name' + i + '.id', did: 'did:plc:user' + i },
  record: { $type: 'app.bsky.feed.post', text, createdAt: new Date(now - age).toISOString(), langs: ['id'] },
});
const lookup = (posts: unknown[]) => async () => Response.json({ posts });
const five = Array.from({ length: 5 }, (_, i) => post(i));

test('independent collection, shared links, deduplication, API, TTL and eviction', { skip }, async () => {
  const { db, d1 } = fakeD1();
  const env = { DB: d1 } as Env;
  const batch = [...five, post(5, 'Banjir Jakarta Selatan https://example.org/a?utm_medium=x'),
    post(6, 'Flooding in South Jakarta https://example.org/a'), post(7, 'Jakarta concert cancelled'), post(8, undefined, 7 * hour)];
  await collect(env, now, lookup(batch));
  await collect(env, now + 120000, lookup(batch));
  const list = await topics(d1, now + 120000);
  assert.equal(list.length, 1);
  assert.equal(list[0].accounts, 7);
  assert.equal(list[0].discussions, 6);
  assert.deepEqual(list[0].regions, ['id']);
  assert.deepEqual(list[0].links, ['https://example.org/a']);
  assert.equal(list[0].trending, false);
  const rows = await discussions(d1, list[0].id, now);
  assert.equal(rows.length, 6);
  assert.equal(rows.find((i) => i.discussion.external)?.discussion.accounts, 2);
  const get = (path: string, method = 'GET') => serveSocial(new Request('https://aster.example/api/social/' + path, { method }), env, {} as ExecutionContext);
  assert.equal((await get('stories', 'POST')).status, 405);
  assert.equal((await get('stories/invalid')).status, 404);
  assert.equal((await get('regions')).status, 200);
  assert.equal((await get('stories')).status, 200);
  assert.equal((await topics(d1, now + 7 * hour)).length, 0);
  await collect(env, now + 25 * hour, lookup([]));
  assert.equal(db.prepare('SELECT COUNT(*) n FROM social_posts').get()?.n, 0);
  db.close();
});

test('insufficient accounts and identical copies do not qualify', { skip }, async () => {
  const { db, d1 } = fakeD1();
  const env = { DB: d1 } as Env;
  await collect(env, now, lookup(five.slice(1)));
  await collect(env, now, lookup(five.map((_, i) => post(10 + i, 'Pemilu Indonesia hasil resmi'))));
  assert.deepEqual(await topics(d1, now), []);
  db.close();
});

test('social AI allocation is independent, capped and optional', { skip }, async () => {
  const { db, d1 } = fakeD1();
  let calls = 0;
  const env = { DB: d1, AI_CLASSIFY: 'on', AI: { run: async () => { calls++; throw Error('unavailable'); } } } as unknown as Env;
  const english = five.map((p, i) => ({ ...p, record: { ...p.record, text: 'South Jakarta flooding update ' + i, langs: ['en'] } }));
  await collect(env, now, lookup(english));
  assert.equal(calls, 1);
  assert.equal((await topics(d1, now)).length, 1);
  db.prepare("UPDATE ai_usage SET tokens=? WHERE kind='social'").run(config.dailyEmbeddingTokens);
  await collect(env, now, lookup([{ ...english[0], uri: english[0].uri + 'x' }]));
  assert.equal(calls, 1);
  db.close();
});

test('long copies are compared by five-token shingles', () => {
  const words = Array.from({ length: 30 }, (_, i) => 'word' + i).join(' ');
  assert.ok(copied(words, words + ' suffix'));
  assert.ok(!copied('short post', 'short post today'));
});

test('separate runs track both hours, reject incomplete coverage and preserve data on failure', { skip }, async () => {
  const { db, d1 } = fakeD1();
  const env = { DB: d1 } as Env;
  const at = Date.now();
  const current = five.map((p) => ({ ...p, record: { ...p.record, createdAt: new Date(at - 1000).toISOString() } }));
  await collect(env, at, lookup(current));
  const topic = (await topics(d1, at))[0];
  assert.equal(topic.trending, false);
  const seed = db.prepare('SELECT seed FROM social_topics').get()!.seed;
  for (const minutes of [25, 49, 73, 97]) {
    db.prepare('INSERT INTO social_samples VALUES(?,?,1)').run(seed!, at - minutes * 60000);
  }
  assert.equal((await topics(d1, at))[0].trending, true);
  db.prepare('INSERT INTO social_samples VALUES(?,?,0)').run(seed!, at - 10 * 60000);
  assert.equal((await topics(d1, at))[0].trending, false);
  await assert.rejects(collect(env, at + 120000, async () => new Response('', { status: 429 })), /429/);
  const res = await serveSocial(new Request('https://aster.example/api/social/stories/' + topic.id), env, {} as ExecutionContext);
  assert.equal(res.status, 200);
  assert.equal((await res.json() as { items: unknown[] }).items.length, 5);
  db.close();
});

test('automatic feed includes recent single-author topics without promoting them', { skip }, async () => {
  const { db, d1 } = fakeD1();
  const env = { DB: d1 } as Env;
  const at = Date.now();
  const batch = [post(1), post(2), post(3, 'Jakarta concert cancelled')].map((p, i) =>
    ({ ...p, record: { ...p.record, createdAt: new Date(at - (i === 2 ? 7 * hour : i * 1000)).toISOString() } }));
  await collect(env, at, lookup(batch));
  const response = await serveSocial(new Request('https://aster.example/api/social/feed'), env, {} as ExecutionContext);
  assert.match(response.headers.get('cache-control')!, /max-age=600/);
  const { posts } = await response.json() as { posts: { regions: string[]; item: { link: string } }[] };
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0].regions, ['id']);
  assert.match(posts[0].item.link, /user1\/post/);
  assert.deepEqual(await topics(d1, at), []);
  db.close();
});

test('cold feed samples configured topics, tolerates partial failure and deduplicates', async () => {
  const calls: string[] = [];
  const result = await fillFeed([], now, async (seed) => {
    calls.push(seed);
    if (seed === 'climate') throw Error('offline');
    return Response.json({ posts: [post(1), post(2, 'Banjir Jakarta Selatan, jalan ditutup 1')] });
  });
  assert.equal(result.length, 1);
  assert.deepEqual(result[0].regions, ['id']);
  assert.equal(result[0].seed, 'technology');
  assert.deepEqual(calls, ['technology', 'climate', 'Indonesia', 'breaking news']);
});
