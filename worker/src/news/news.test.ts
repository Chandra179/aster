import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FeedError, type FeedItem, type FetchResult } from '../../../src/lib/feeds/feeds.ts';
import type { NewsSource } from '../../../src/lib/news/news.ts';
import { decodeVector } from '../../../src/lib/news/stories.ts';
import type { Env } from '../env.ts';
import { estimateTokens, postText } from '../ai/ai-classify.ts';
import { NEWS_DAILY_TOKEN_CAP } from './embed-plan.ts';
import { LANE_FEED_PATHS, NEWS_FEED_CHARS, NEWS_TTL, runNews, serveLaneRss, serveNews, type NewsFetcher } from './news.ts';
import { fakeD1, skip } from '../test-support/test-db.ts';

const NOW = new Date(Date.UTC(2026, 9, 31, 12));
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const minutes = (m: number) => new Date(NOW.getTime() + m * 60 * 1000);

const FEEDS: NewsSource[] = [
  { name: 'BBC News · World', outlet: 'BBC News', section: 'World', siteUrl: 'https://bbc.example', feedUrl: 'https://bbc.example/world.xml' },
  { name: 'BBC News · Business', outlet: 'BBC News', section: 'Economy', siteUrl: 'https://bbc.example', feedUrl: 'https://bbc.example/business.xml' },
  { name: 'CNBC', outlet: 'CNBC', section: 'Economy', siteUrl: 'https://cnbc.example', feedUrl: 'https://cnbc.example/rss' },
];

const item = (title: string, hoursAgo: number, link = `https://news.example/${encodeURIComponent(title)}`): FeedItem => ({
  source: 'feed',
  title,
  link,
  date: new Date(NOW.getTime() - hoursAgo * HOUR),
  summary: `About ${title}`,
});

// Every text becomes a small vector that depends on its length, so each post has one and it can be told apart.
function fakeAi() {
  const calls: string[][] = [];
  const ai = {
    run: async (_model: string, input: { text: string[] }) => {
      calls.push(input.text);
      return { data: input.text.map((t) => [t.length, 1, -1, 2]) };
    },
  };
  return { ai: ai as unknown as Ai, calls };
}

function setup(over: Partial<Env> = {}) {
  const { d1, db } = fakeD1();
  const { ai, calls } = fakeAi();
  const env = { DB: d1, AI: ai, AI_CLASSIFY: 'on', FEEDS: {} as KVNamespace, ASSETS: {} as Fetcher, SITE_URL: 'https://site.example', ...over } as Env;
  const rows = (sql: string) => db.prepare(sql).all() as Record<string, unknown>[];
  return { env, db, calls, rows };
}

const serving = (lists: Record<string, FeedItem[]>): { fetcher: NewsFetcher; asked: string[]; validators: (unknown | undefined)[] } => {
  const asked: string[] = [];
  const validators: (unknown | undefined)[] = [];
  const fetcher: NewsFetcher = async (source, previous) => {
    asked.push(source.name);
    validators.push(previous);
    const items = lists[source.name];
    if (!items) throw new FeedError('HTTP 500', true);
    return { items, etag: 'tag-1' } satisfies FetchResult;
  };
  return { fetcher, asked, validators };
};

test('a run reads one feed, keeps its posts from the last two days under the outlet, and embeds them', { skip }, async () => {
  const { env, rows, calls } = setup();
  const { fetcher, asked } = serving({
    'BBC News · World': [item('Fresh story', 2), item('Yesterday story', 20), item('Months old, listed anyway', 24 * 90)],
  });
  const run = await runNews(env, FEEDS.slice(0, 1), fetcher, NOW);
  assert.deepEqual(asked, ['BBC News · World']);
  const posts = rows('SELECT outlet, section, title, vector IS NOT NULL AS has_vector FROM news_posts ORDER BY title');
  assert.equal(run.added, posts.length);
  assert.ok(posts.every((p) => p.outlet === 'BBC News' && p.has_vector === 1));
  assert.ok(!posts.some((p) => String(p.title).startsWith('Months old')));
  assert.equal(run.embedded, posts.length);
  assert.equal(calls.length, 1);
});

test('a feed is read with its own size limit, or the default one', { skip }, async () => {
  const { env } = setup();
  const limits: (number | undefined)[] = [];
  const fetcher: NewsFetcher = async (_source, _previous, maxChars) => {
    limits.push(maxChars);
    return { items: [] };
  };
  const slow: NewsSource = { name: 'Slow feed', outlet: 'Slow', section: 'Asia', siteUrl: 'https://slow.example', feedUrl: 'https://slow.example/rss', maxChars: 25_000 };
  await runNews(env, [slow], fetcher, NOW);
  await runNews(env, [FEEDS[0]!], fetcher, minutes(1));
  assert.deepEqual(limits, [25_000, NEWS_FEED_CHARS]);
});

test('the section is the one of the feed that listed the post first, and the same link is stored once', { skip }, async () => {
  const { env, rows } = setup();
  const same = item('Shared story', 3, 'https://bbc.example/shared');
  const { fetcher } = serving({ 'BBC News · World': [same], 'BBC News · Business': [same, item('Only in business', 4)] });
  await runNews(env, FEEDS, fetcher, NOW);
  await runNews(env, FEEDS, fetcher, minutes(5));
  await runNews(env, FEEDS, fetcher, minutes(10));
  const posts = rows('SELECT link, section FROM news_posts ORDER BY link');
  assert.equal(posts.length, 2);
  assert.equal(posts.find((p) => p.link === 'https://bbc.example/shared')!.section, 'Economy');
});

test('feeds are read longest-waiting first, never-read first, and not again before their time is up', { skip }, async () => {
  const { env } = setup();
  const lists = Object.fromEntries(FEEDS.map((f) => [f.name, [item(`Story of ${f.name}`, 1)]]));
  const { fetcher, asked } = serving(lists);
  await runNews(env, FEEDS, fetcher, NOW);
  await runNews(env, FEEDS, fetcher, minutes(2));
  await runNews(env, FEEDS, fetcher, minutes(4));
  assert.deepEqual([...asked].sort(), FEEDS.map((f) => f.name).sort());
  // All were read a few minutes ago: nothing is due.
  await runNews(env, FEEDS, fetcher, minutes(6));
  assert.equal(asked.length, 3);
  // Half an hour later (the wait for a feed with too few posts to judge) the oldest read is due again.
  await runNews(env, FEEDS, fetcher, minutes(NEWS_TTL.fallback / 60_000 + 1));
  assert.equal(asked.length, 4);
  assert.equal(asked[3], asked[0]);
});

test('an unchanged feed (not modified) keeps its posts and sends the validators next time', { skip }, async () => {
  const { env, rows } = setup();
  let call = 0;
  const seen: unknown[] = [];
  const fetcher: NewsFetcher = async (_s, previous) => {
    seen.push(previous);
    return call++ === 0 ? { items: [item('Story', 1)], etag: 'tag-1', lastModified: 'Sat, 31 Oct 2026 11:00:00 GMT' } : { items: null, ...previous };
  };
  const one = [FEEDS[0]!];
  await runNews(env, one, fetcher, NOW);
  const run = await runNews(env, one, fetcher, minutes(NEWS_TTL.fallback / 60_000 + 1));
  assert.equal(run.added, 0);
  assert.deepEqual(seen[1], { etag: 'tag-1', lastModified: 'Sat, 31 Oct 2026 11:00:00 GMT' });
  assert.equal(rows('SELECT * FROM news_posts').length, 1);
  assert.equal(rows('SELECT ok FROM news_feeds')[0]!.ok, 1);
});

test('a failing feed is noted, retried after half an hour, and honours a long Retry-After', { skip }, async () => {
  const { env, rows } = setup();
  let fail: FeedError | null = new FeedError('HTTP 500', true);
  const fetcher: NewsFetcher = async () => {
    if (fail) throw fail;
    return { items: [item('Back', 1)] };
  };
  const one = [FEEDS[2]!];
  await runNews(env, one, fetcher, NOW);
  assert.deepEqual({ ...rows('SELECT ok, error FROM news_feeds')[0] }, { ok: 0, error: 'HTTP 500' });
  fail = null;
  await runNews(env, one, fetcher, minutes(10));
  assert.equal(rows('SELECT * FROM news_posts').length, 0);
  await runNews(env, one, fetcher, minutes(31));
  assert.equal(rows('SELECT * FROM news_posts').length, 1);

  const later = setup();
  const limited = new FeedError('HTTP 429', false, 6 * HOUR);
  await runNews(later.env, one, async () => { throw limited; }, NOW);
  await runNews(later.env, one, fetcher, minutes(60));
  assert.equal(later.rows('SELECT * FROM news_posts').length, 0);
  await runNews(later.env, one, fetcher, new Date(NOW.getTime() + 6 * HOUR + 60_000));
  assert.equal(later.rows('SELECT * FROM news_posts').length, 1);
});

test('posts older than four days are deleted', { skip }, async () => {
  const { env, db, rows } = setup();
  db.prepare("INSERT INTO news_posts (link, outlet, section, title, date) VALUES ('https://old.example/a', 'CNBC', 'Economy', 'Old', ?)").run(new Date(NOW.getTime() - 5 * DAY).toISOString());
  db.prepare("INSERT INTO news_posts (link, outlet, section, title, date) VALUES ('https://old.example/b', 'CNBC', 'Economy', 'Three days', ?)").run(new Date(NOW.getTime() - 3 * DAY).toISOString());
  await runNews(env, [FEEDS[2]!], serving({ CNBC: [item('Today', 1)] }).fetcher, NOW);
  assert.deepEqual(rows('SELECT title FROM news_posts ORDER BY title').map((r) => r.title), ['Three days', 'Today']);
});

test('posts without a vector, or with one from another model, are embedded later, newest first', { skip }, async () => {
  const { env, rows, calls } = setup();
  const failing = { run: async () => { throw new Error('AI down'); } } as unknown as Ai;
  const quiet = console.log;
  console.log = () => undefined;
  const feed = [FEEDS[2]!];
  const { fetcher } = serving({ CNBC: [item('One', 1), item('Two', 2)] });
  try {
    const broken = await runNews({ ...env, AI: failing }, feed, fetcher, NOW);
    assert.equal(broken.added, 2);
    assert.equal(broken.embedded, 0);
    assert.equal(rows('SELECT * FROM news_posts WHERE vector IS NOT NULL').length, 0);
    assert.equal(rows('SELECT * FROM news_posts WHERE embed_failed_at IS NOT NULL').length, 2, 'both are marked');
    // The batch is left alone for a while: the next run, with the AI working again, does not pick it up at once.
    const early = await runNews(env, feed, fetcher, minutes(1));
    assert.equal(early.embedded, 0);
    assert.equal(calls.length, 0);
    // After the wait the posts are tried one at a time, one per run, newest first.
    const first = await runNews(env, feed, fetcher, minutes(20));
    assert.equal(first.embedded, 1);
    assert.equal(calls[0]!.length, 1);
    assert.equal(calls[0]![0]!.startsWith('One'), true);
    const second = await runNews(env, feed, fetcher, minutes(22));
    assert.equal(second.embedded, 1);
    assert.equal(rows('SELECT * FROM news_posts WHERE vector IS NOT NULL AND embed_failed_at IS NULL').length, 2, 'the mark is cleared with the vector');
    // A model change makes the old vectors stale; they are embedded as a batch again.
    const next = await runNews({ ...env, AI_MODEL: 'other-model' }, feed, fetcher, minutes(24));
    assert.equal(next.embedded, 2);
    assert.deepEqual([...new Set(rows('SELECT model FROM news_posts').map((r) => r.model))], ['other-model']);
  } finally {
    console.log = quiet;
  }
});

test('one post the model cannot take does not hold up the others or newer posts', { skip }, async () => {
  const { env, db, rows } = setup();
  const calls: string[][] = [];
  const picky = {
    run: async (_model: string, input: { text: string[] }) => {
      calls.push(input.text);
      if (input.text.some((t) => t.includes('POISON'))) throw new Error('the model rejected a text');
      return { data: input.text.map((t) => [t.length, 1, -1, 2]) };
    },
  } as unknown as Ai;
  const quiet = console.log;
  console.log = () => undefined;
  const feed = [FEEDS[2]!];
  const list = [item('POISON', 1), item('Good A', 2), item('Good B', 3), item('Good C', 4)];
  try {
    const first = await runNews({ ...env, AI: picky }, feed, serving({ CNBC: list }).fetcher, NOW);
    assert.equal(first.embedded, 0, 'the batch failed as a whole');
    // A newer post arrives: it is embedded at once, although the rest are waiting out the mark.
    db.prepare("INSERT INTO news_posts (link, outlet, section, title, summary, date) VALUES ('https://x.example/new', 'CNBC', 'Economy', 'Newer', 'About Newer', ?)").run(new Date(NOW.getTime() - 0.5 * HOUR).toISOString());
    assert.equal((await runNews({ ...env, AI: picky }, feed, serving({ CNBC: list }).fetcher, minutes(1))).embedded, 1);
    // After the wait, one post per run: the poisoned one fails alone, the others get their vectors.
    let embedded = 0;
    for (let m = 20; m <= 40; m += 2) embedded += (await runNews({ ...env, AI: picky }, feed, serving({ CNBC: list }).fetcher, minutes(m))).embedded;
    assert.equal(embedded, 3);
    const without = rows('SELECT title FROM news_posts WHERE vector IS NULL').map((r) => r.title);
    assert.deepEqual(without, ['POISON']);
    assert.ok(calls.some((texts) => texts.length === 1 && texts[0]!.startsWith('POISON')), 'it was tried on its own');
  } finally {
    console.log = quiet;
  }
});

const TODAY = '2026-10-31';

test('embedding is counted per day, and stops at the daily ceiling', { skip }, async () => {
  const { env, db, rows, calls } = setup();
  const feed = [FEEDS[2]!];
  const { fetcher } = serving({ CNBC: [item('One', 1), item('Two', 2), item('Three', 3)] });
  // Yesterday's use does not count; today is within one post of the ceiling.
  db.prepare("INSERT INTO ai_usage (day, kind, tokens) VALUES ('2026-10-30', 'news', 999999999)").run();
  db.prepare("INSERT INTO ai_usage (day, kind, tokens) VALUES (?, 'news', ?)").run(TODAY, NEWS_DAILY_TOKEN_CAP - 5);
  const run = await runNews(env, feed, fetcher, NOW);
  assert.equal(run.added, 3);
  assert.equal(run.embedded, 1, 'room for one post only');
  assert.equal(calls[0]!.length, 1);
  assert.equal(calls[0]![0]!.startsWith('One'), true, 'the newest first');
  assert.equal(db.prepare("SELECT tokens FROM ai_usage WHERE day = ? AND kind = 'news'").get(TODAY)!.tokens, NEWS_DAILY_TOKEN_CAP - 5 + estimateTokens([postText({ title: 'One', summary: 'About One' })]));
  // At the ceiling nothing is sent, however many runs come.
  for (const m of [2, 4, 6]) assert.equal((await runNews(env, feed, fetcher, minutes(m))).embedded, 0);
  assert.equal(calls.length, 1);
  assert.equal(rows('SELECT * FROM news_posts WHERE vector IS NULL').length, 2);
  // The next day it starts again.
  const tomorrow = new Date(NOW.getTime() + DAY);
  assert.equal((await runNews(env, feed, serving({ CNBC: [item('One', 1), item('Two', 2), item('Three', 3)] }).fetcher, tomorrow)).embedded, 2);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ai_usage WHERE day = '2026-10-30'").get()!.n, 1, 'recent days are kept, older ones dropped');
});

test('a failed call is counted too', { skip }, async () => {
  const { env, db } = setup();
  const failing = { run: async () => { throw new Error('AI down'); } } as unknown as Ai;
  const quiet = console.log;
  console.log = () => undefined;
  try {
    await runNews({ ...env, AI: failing }, [FEEDS[2]!], serving({ CNBC: [item('One', 1)] }).fetcher, NOW);
  } finally {
    console.log = quiet;
  }
  assert.ok((db.prepare("SELECT tokens FROM ai_usage WHERE day = ? AND kind = 'news'").get(TODAY)!.tokens as number) > 0);
});

function newsConfig(overrides: Partial<Env> = {}) {
  const DB = { prepare: () => { throw new Error('unexpected database access'); } } as unknown as D1Database;
  return { AI: {} as Ai, AI_CLASSIFY: 'on', DB, ...overrides } as Env;
}

test('nothing runs without the database or without AI', async () => {
  const noDb = newsConfig({ DB: undefined });
  const { fetcher, asked } = serving({ CNBC: [item('One', 1)] });
  assert.deepEqual(await runNews(noDb, FEEDS, fetcher, NOW), { added: 0, embedded: 0 });
  const noAi = newsConfig({ AI_CLASSIFY: 'off' });
  assert.deepEqual(await runNews(noAi, FEEDS, fetcher, NOW), { added: 0, embedded: 0 });
  assert.equal(asked.length, 0);
});

function edge() {
  const stored = new Map<string, Response>();
  return {
    stored,
    match: async (r: Request) => stored.get(r.url)?.clone(),
    put: async (r: Request, res: Response) => void stored.set(r.url, res),
  };
}
const ctx = () => {
  const pending: Promise<unknown>[] = [];
  return { waitUntil: (p: Promise<unknown>) => void pending.push(p), done: () => Promise.all(pending) };
};

test('/api/news serves the last 48 hours newest first, /api/news-vectors their vectors, both from the edge copy when there is one', { skip }, async () => {
  const { env, db } = setup();
  const feed = [FEEDS[0]!];
  await runNews(env, feed, serving({ 'BBC News · World': [item('Newest', 1), item('Older', 30)] }).fetcher, NOW);
  // A post past the 48 hours, and one with no vector yet.
  db.prepare("INSERT INTO news_posts (link, outlet, section, title, date) VALUES ('https://x.example/old', 'CNBC', 'Economy', 'Too old', ?)").run(new Date(NOW.getTime() - 60 * HOUR).toISOString());
  db.prepare("INSERT INTO news_posts (link, outlet, section, title, date) VALUES ('https://x.example/new', 'CNBC', 'Economy', 'No vector yet', ?)").run(new Date(NOW.getTime() - 1.5 * HOUR).toISOString());

  const cache = edge();
  const c = ctx();
  const posts = await serveNews(new Request('https://site.example/api/news'), env, c, 'posts', cache, NOW);
  const body = (await posts.json()) as { items: { source: string; section: string; title: string; link: string; date: string; summary: string }[]; feeds: { name: string; ok: number | null; error: string | null; checked_at: string }[] };
  assert.deepEqual(body.items.map((i) => i.title), ['Newest', 'No vector yet', 'Older']);
  assert.deepEqual(Object.keys(body.items[0]!).sort(), ['date', 'lane', 'link', 'section', 'source', 'summary', 'title']);
  assert.equal(body.items[0]!.source, 'BBC News');
  // The state of each feed that has been read, for the Sources list.
  assert.deepEqual(body.feeds.map((f) => [f.name, f.ok, f.error]), [['BBC News · World', 1, null]]);
  assert.match(posts.headers.get('cache-control')!, /max-age=300/);

  const vectors = await serveNews(new Request('https://site.example/api/news-vectors'), env, c, 'vectors', cache, NOW);
  const v = (await vectors.json()) as { model: string; vectors: Record<string, string> };
  assert.equal(v.model, '@cf/baai/bge-small-en-v1.5');
  assert.equal(Object.keys(v.vectors).length, 2);
  assert.equal(decodeVector(Object.values(v.vectors)[0]!).length, 4);

  await c.done();
  assert.equal(cache.stored.size, 2);
  // The second request is answered by the edge copy: nothing reads the database.
  const broken = { ...env, DB: { prepare: () => { throw new Error('database read'); } } as unknown as D1Database };
  const again = await serveNews(new Request('https://site.example/api/news'), broken, c, 'posts', cache, NOW);
  assert.equal(((await again.json()) as { items: unknown[] }).items.length, 3);
});

test('/api/news lists a failed feed with a general reason, not the exception text', { skip }, async () => {
  const { env, db } = setup();
  const fetcher: NewsFetcher = async () => {
    throw new FeedError('connect ECONNREFUSED 10.0.0.5:443', true);
  };
  await runNews(env, [FEEDS[2]!], fetcher, NOW);
  assert.equal(db.prepare('SELECT error FROM news_feeds').get()!.error, 'connect ECONNREFUSED 10.0.0.5:443', 'the stored state keeps it');
  const res = await serveNews(new Request('https://site.example/api/news'), env, ctx(), 'posts', edge(), NOW);
  const body = (await res.json()) as { feeds: { name: string; error: string | null }[] };
  assert.deepEqual(body.feeds.map((f) => [f.name, f.error]), [['CNBC', 'Could not be fetched']]);
});

test('/api/news and /api/news-vectors are kept under their path alone: a query string never reaches the database', { skip }, async () => {
  const { env } = setup();
  const cache = edge();
  const c = ctx();
  await serveNews(new Request('https://site.example/api/news'), env, c, 'posts', cache, NOW);
  await serveNews(new Request('https://site.example/api/news-vectors'), env, c, 'vectors', cache, NOW);
  await c.done();
  assert.deepEqual([...cache.stored.keys()].sort(), ['https://site.example/api/news', 'https://site.example/api/news-vectors']);
  const broken = { ...env, DB: { prepare: () => { throw new Error('database read'); } } as unknown as D1Database };
  for (const query of ['?x=1', '?x=2&y=3']) {
    assert.equal((await serveNews(new Request(`https://site.example/api/news${query}`), broken, c, 'posts', cache, NOW)).status, 200);
    assert.equal((await serveNews(new Request(`https://site.example/api/news-vectors${query}`), broken, c, 'vectors', cache, NOW)).status, 200);
  }
  await c.done();
  assert.equal(cache.stored.size, 2);
});

test('/api/news is a 404 where news is not set up, and an empty list is only cached for a minute', { skip }, async () => {
  const off = await serveNews(new Request('https://site.example/api/news'), setup({ AI_CLASSIFY: 'off' }).env, ctx(), 'posts', edge(), NOW);
  assert.equal(off.status, 404);
  const empty = await serveNews(new Request('https://site.example/api/news-vectors'), setup().env, ctx(), 'vectors', edge(), NOW);
  assert.equal(empty.status, 200);
  assert.deepEqual(await empty.json(), { model: null, vectors: {} });
  assert.match(empty.headers.get('cache-control')!, /max-age=60$/);
});

test('/api/news-status says whether news is set up, without reading the database', async () => {
  const asked = async (env: Env) => (await (await serveNews(new Request('https://site.example/api/news-status'), env, ctx(), 'status', edge(), NOW)).json()) as { on: boolean };
  assert.deepEqual(await asked(newsConfig()), { on: true });
  assert.deepEqual(await asked(newsConfig({ AI_CLASSIFY: 'off' })), { on: false });
  assert.deepEqual(await asked(newsConfig({ DB: undefined })), { on: false });
});

test('a feed of the environment lane stores its posts under that lane, and /api/news serves the lane with each post', { skip }, async () => {
  const { env, rows } = setup();
  const feeds: NewsSource[] = [
    { name: 'Carbon Brief', outlet: 'Carbon Brief', section: 'Global', lane: 'environment', siteUrl: 'https://cb.example', feedUrl: 'https://cb.example/feed' },
    FEEDS[2]!,
  ];
  const { fetcher } = serving({ 'Carbon Brief': [item('Coal use falls', 3)], CNBC: [item('Oil edges up', 3)] });
  await runNews(env, feeds, fetcher, NOW);
  await runNews(env, feeds, fetcher, minutes(1));
  assert.deepEqual(rows('SELECT outlet, lane FROM news_posts ORDER BY outlet').map((r) => ({ ...r })), [
    { outlet: 'CNBC', lane: 'news' },
    { outlet: 'Carbon Brief', lane: 'environment' },
  ]);
  const res = await serveNews(new Request('https://site.example/api/news'), env, { waitUntil() {} }, 'posts', undefined, NOW);
  const body = (await res.json()) as { items: { source: string; lane: string }[] };
  assert.deepEqual(body.items.map((i) => [i.source, i.lane]).sort(), [['CNBC', 'news'], ['Carbon Brief', 'environment']]);
});

test('each lane has its own RSS feed with its newest posts, from the edge copy when there is one', { skip }, async () => {
  const { env, db } = setup();
  const add = db.prepare('INSERT INTO news_posts (link, outlet, section, lane, title, summary, date) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const at = (h: number) => new Date(NOW.getTime() - h * HOUR).toISOString();
  add.run('https://n.example/1', 'BBC News', 'World', 'news', 'Older & news', 'About <it>', at(5));
  add.run('https://n.example/2', 'CNBC', 'Economy', 'news', 'Newest news', '', at(1));
  add.run('https://n.example/3', 'Carbon Brief', 'Global', 'environment', 'A climate post', 'Warm', at(2));
  add.run('https://n.example/old', 'BBC News', 'World', 'news', 'Past the window', '', at(60));

  assert.deepEqual(LANE_FEED_PATHS, { '/reads/news.xml': 'news', '/reads/environment.xml': 'environment' });
  const cache = edge();
  const c = ctx();
  const news = await serveLaneRss(new Request('https://site.example/reads/news.xml'), env, c, 'news', cache, NOW);
  assert.equal(news.status, 200);
  assert.match(news.headers.get('content-type')!, /^application\/rss\+xml/);
  const xml = await news.text();
  assert.match(xml, /<title>Reads: News<\/title>/);
  assert.deepEqual([...xml.matchAll(/<item>\s*<title>([^<]*)<\/title>/g)].map((m) => m[1]), ['CNBC: Newest news', 'BBC News: Older &amp; news']);
  assert.match(xml, /<description>About &lt;it&gt;<\/description>/);
  assert.doesNotMatch(xml, /climate post|Past the window/);

  const environment = await (await serveLaneRss(new Request('https://site.example/reads/environment.xml'), env, c, 'environment', cache, NOW)).text();
  assert.match(environment, /<title>Reads: Environment<\/title>/);
  assert.match(environment, /Carbon Brief: A climate post/);
  assert.doesNotMatch(environment, /Newest news/);

  // A lane with no posts is an empty feed that is cached for a minute only.
  db.exec('DELETE FROM news_posts');
  const empty = await serveLaneRss(new Request('https://site.example/reads/news.xml'), env, c, 'news', edge(), NOW);
  assert.equal(empty.status, 200);
  assert.equal(empty.headers.get('cache-control'), 'public, max-age=60');
  assert.doesNotMatch(await empty.text(), /<item>/);
});

test('a lane feed is a 404 where news is not set up', async () => {
  const env = newsConfig({ AI_CLASSIFY: 'off' });
  const res = await serveLaneRss(new Request('https://site.example/reads/news.xml'), env, ctx(), 'news', edge(), NOW);
  assert.equal(res.status, 404);
});
