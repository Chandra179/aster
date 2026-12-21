import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activity, refreshCards, serveCard } from './bluesky-cards.ts';
import { CARD_TTL, type CardActivity } from '../../../src/lib/social/bluesky.ts';
import { fakeD1, skip } from '../test-support/test-db.ts';

const now = Date.parse('2026-12-12T12:00:00Z');
const hour = 3_600_000;
const q = 'senate funding bill';
function post(id: number, age = 0, text = q, key = id) {
  const did = 'did:plc:test' + id;
  return {
    uri: 'at://' + did + '/app.bsky.feed.post/' + key,
    author: { handle: 'author' + id + '.example', did },
    record: { $type: 'app.bsky.feed.post', createdAt: new Date(now - age).toISOString(), text },
  };
}
const five = Array.from({ length: 5 }, (_, i) => post(i));

test('counts separate discussions and unique authors, excluding irrelevant posts and duplicate shares', () => {
  const text = q + ' https://example.org/news';
  const result = activity({ posts: [post(1, 0, text), post(1, 0, text), post(2, 0, text), post(2, 0, q, 33), post(3, 0, 'senate race')] }, q, now);
  assert.equal(result.accounts, 2);
  assert.equal(result.discussions, 2);
  assert.equal(result.trending, false);
  assert.equal(result.sampledAt, now);
});

test('Trending requires five distinct authors, doubling and coverage of the preceding hour', () => {
  const trend = (posts: ReturnType<typeof post>[]) => activity({ posts }, q, now).trending;
  assert.equal(trend([...five.slice(1), post(1, 0, q, 99)]), false);
  assert.equal(trend([...five, post(6, hour), post(7, hour)]), true);
  assert.equal(trend([...five, post(6, hour), post(7, hour), post(8, hour)]), false);
  assert.equal(trend(Array.from({ length: 25 }, (_, i) => post(i))), false);
});

const links = ['https://news.example/1', 'https://news.example/2'];
function setup() {
  const { db, d1 } = fakeD1();
  links.forEach((link, i) => db.prepare('INSERT INTO news_posts(link,outlet,title,section,date) VALUES (?,?,?,?,?)')
    .run(link, 'outlet' + i, 'Senate funding bill', 'World', new Date(now).toISOString()));
  const env = { DB: d1, BLUESKY_LIMIT: { limit: async () => ({ success: true }) } };
  return { db, env };
}
const request = (items = links) => new Request('https://aster.example/api/bluesky-card', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ links: items }),
});

test('a cold lookup, concurrent readers, cron refresh, failure and eviction share one cache', { skip }, async () => {
  const { db, env } = setup();
  let calls = 0;
  const lookup = async (query: string) => {
    assert.equal(query, q);
    calls++;
    return Response.json({ posts: calls === 1 ? five : [post(1)] });
  };
  const read = async (at: number) => (await serveCard(request(), env, at, lookup)).json() as Promise<CardActivity | null>;
  const first = await Promise.all([read(now), read(now)]);
  assert.ok(first.some((data) => data?.trending));
  assert.equal((await read(now + CARD_TTL - 1))?.accounts, 5);
  assert.equal(calls, 1);
  await refreshCards(env.DB, now + CARD_TTL, lookup);
  assert.equal((await read(now + CARD_TTL + 1))?.accounts, 1);
  assert.equal(calls, 2);
  const fail = async () => new Response('', { status: 503 });
  const stale = await serveCard(request(), env, now + 2 * CARD_TTL, fail);
  assert.equal((await stale.json() as CardActivity).accounts, 1);
  assert.equal(await (await serveCard(request(), env, now + 3 * CARD_TTL, fail)).json(), null);
  await refreshCards(env.DB, now + 2 * hour, lookup);
  assert.equal(db.prepare('SELECT count(*) AS n FROM bluesky_cards').get()?.n, 0);
  db.close();
});

test('only public articles from distinct outlets qualify and card limits are isolated', { skip }, async () => {
  const { db, env } = setup();
  let calls = 0;
  const lookup = async () => { calls++; return Response.json({ posts: [] }); };
  for (const items of [[], [links[0], links[0]], [links[1], 'unknown']]) {
    assert.equal((await serveCard(request(items), env, now, lookup)).status, 400);
  }
  const limit = async ({ key }: { key: string }) => ({ success: !key.startsWith('cards:') });
  assert.equal((await serveCard(request(), { ...env, BLUESKY_LIMIT: { limit } }, now, lookup)).status, 429);
  assert.equal(calls, 0);
  db.close();
});

test('overlapping full pages recover coverage, deduplicate and reset on a sampling gap', { skip }, async () => {
  const { db, env } = setup();
  const read = async (at: number, posts: ReturnType<typeof post>[]) =>
    (await serveCard(request(), env, at, async () => Response.json({ posts }))).json() as Promise<CardActivity>;
  const earlier = [post(90, hour), ...five];
  await read(now, earlier);
  const full = [...five, ...Array.from({ length: 20 }, (_, i) => post(10 + i, -CARD_TTL))];
  const joined = await read(now + CARD_TTL, full);
  assert.equal(joined.covered, true);
  assert.equal(joined.accounts, 26);
  assert.equal(joined.previous, 1);
  assert.equal(joined.recent, 25);
  assert.equal(joined.trending, true);
  assert.doesNotMatch(String(db.prepare('SELECT events FROM bluesky_history').get()?.events), /did:|bsky.app/);
  const gap = await read(now + 3 * CARD_TTL, Array.from({ length: 25 }, (_, i) => post(i, -3 * CARD_TTL)));
  assert.equal(gap.covered, false);
  assert.equal(gap.trending, false);
  assert.equal(gap.accounts, 25);
  await refreshCards(env.DB, now + 3 * hour);
  assert.equal(db.prepare('SELECT count(*) AS n FROM bluesky_history').get()?.n, 0);
  db.close();
});
