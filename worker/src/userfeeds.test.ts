import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
// The page's own address check must refuse everything the Worker refuses.
import { checkFeedUrl } from '../../src/lib/feed-url.ts';
import { FeedError } from '../../src/lib/feeds.ts';
import { sha256Hex } from './http.ts';
import { CRASH_ERROR } from './ingest.ts';
import { BadRequest } from './state.ts';
import { fakeD1, skip } from './test-db.ts';
import { endlessUpload } from './test-upload.ts';
import {
  FEED_ADDS_PER_USER_DAY,
  FEED_ADDS_SITE_DAY,
  FEED_REFRESH_CRON,
  FRESH_MS,
  MAX_FEEDS,
  MAX_FEED_BYTES,
  RETRY_BASE_MS,
  fetchUserFeed,
  handleFeeds,
  isFeedDue,
  isUserFeedSchedule,
  normalizeFeedUrl,
  refreshUserFeed,
  type UserFeed,
  type UserFeedEnv,
} from './userfeeds.ts';

const ORIGIN = 'https://site.example';
const NOW = Date.UTC(2026, 9, 29, 12);
const HOUR = 60 * 60 * 1000;

test('four triggers preserve the curated and user feed refresh minutes', () => {
  const path = fileURLToPath(new URL('../wrangler.jsonc', import.meta.url));
  const { config, error } = ts.readConfigFile(path, ts.sys.readFile);
  assert.equal(error, undefined);
  assert.deepEqual(config.triggers.crons, [FEED_REFRESH_CRON, '*/2 * * * *', '* * * * *', '1-59/2 * * * *']);

  const [minutes, ...fields] = FEED_REFRESH_CRON.split(' ');
  assert.deepEqual(fields, ['*', '*', '*', '*']);
  const scheduled = minutes.split(',').map(Number);
  const isUserFeedMinute = (minute: number) => isUserFeedSchedule(FEED_REFRESH_CRON, NOW + minute * 60_000);
  const curated = Array.from({ length: 12 }, (_, slot) => slot * 5);
  assert.deepEqual(scheduled.filter(isUserFeedMinute), curated.map((minute) => minute + 2));
  assert.deepEqual(scheduled.filter((minute) => !isUserFeedMinute(minute)), curated);
  assert.equal(isUserFeedSchedule('2-59/5 * * * *', NOW), true);
  assert.equal(isUserFeedSchedule('*/5 * * * *', NOW + 2 * 60_000), false);
});

const rss = (title = 'Example', n = 2) => `<?xml version="1.0"?><rss version="2.0"><channel><title>${title}</title>${Array.from(
  { length: n },
  (_, i) => `<item><title>Post ${i}</title><link>https://example.com/p${i}</link><pubDate>Tue, 20 Oct 2026 1${i}:00:00 GMT</pubDate><description>Summary ${i}</description></item>`,
).join('')}</channel></rss>`;

function fakeKv() {
  const store = new Map<string, string>();
  const kv = {
    get: async (key: string) => (store.has(key) ? JSON.parse(store.get(key)!) : null),
    put: async (key: string, value: string) => void store.set(key, value),
    delete: async (key: string) => void store.delete(key),
  };
  return { kv: kv as unknown as KVNamespace, store };
}

// A signed-in user: a users row plus a session whose token hash matches the cookie.
async function setup(extra: Partial<UserFeedEnv> = {}) {
  const { d1, db } = fakeD1();
  const { kv, store } = fakeKv();
  const env: UserFeedEnv = { DB: d1, FEEDS: kv, GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret', ...extra };
  async function user(id: string) {
    db.prepare('INSERT INTO users (id, google_sub, name, picture, created_at) VALUES (?, ?, ?, NULL, 0)').run(id, `sub-${id}`, id);
    const token = `token-${id}`;
    db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, 0, ?)').run(
      await sha256Hex(token),
      id,
      NOW + HOUR,
    );
    return `__Host-session=${token}`;
  }
  return { env, db, store, user };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const body = async (res: Response): Promise<any> => res.json();

const feedOf = (title = 'Example'): UserFeed => ({
  title,
  items: [
    { source: '', title: 'Post 0', link: 'https://example.com/p0', date: '2026-10-20T10:00:00.000Z', summary: 's0' },
    { source: '', title: 'Post 1', link: 'https://example.com/p1', date: '2026-10-21T10:00:00.000Z', summary: 's1' },
  ],
});

const call = (env: UserFeedEnv, method: string, cookie: string, body?: unknown, fetcher = async () => feedOf(), headers: Record<string, string> = {}, at = NOW) =>
  handleFeeds(
    new Request(`${ORIGIN}/api/feeds`, {
      method,
      headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(cookie ? { cookie } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
    fetcher,
    at,
  );

test('normalizeFeedUrl accepts public https addresses and refuses the rest', () => {
  assert.equal(normalizeFeedUrl(' https://Example.com/feed#top '), 'https://example.com/feed');
  for (const bad of [
    'http://example.com/feed',
    'javascript:alert(1)',
    'https://user:pw@example.com/feed',
    'https://example.com:8443/feed',
    'https://127.0.0.1/feed',
    'https://2130706433/feed',
    'https://[::1]/feed',
    'https://localhost/feed',
    'https://printer.local/feed',
    'https://db.internal/feed',
    'https://intranet/feed',
    'not a url',
    '',
    42,
  ]) {
    assert.throws(() => normalizeFeedUrl(bad), BadRequest, String(bad));
    assert.equal(checkFeedUrl(bad).ok, false, `page check: ${String(bad)}`);
  }
  assert.deepEqual(checkFeedUrl(' https://Example.com/feed#top '), { ok: true, url: 'https://example.com/feed' });
});

test('fetchUserFeed parses a feed and returns its title and posts', async () => {
  const feed = await fetchUserFeed('https://example.com/feed', async () => new Response(rss('My Blog')));
  assert.equal(feed.title, 'My Blog');
  assert.equal(feed.items.length, 2);
  assert.equal(feed.items[0].source, '');
  assert.ok(feed.items[0].date >= feed.items[1].date, 'newest first');
});

test('fetchUserFeed checks every redirect hop', async () => {
  const urls: string[] = [];
  const fetcher = (async (url: string) => {
    urls.push(url);
    return url.endsWith('/a')
      ? new Response(null, { status: 302, headers: { location: 'https://other.example/b' } })
      : new Response(rss());
  }) as typeof fetch;
  assert.equal((await fetchUserFeed('https://example.com/a', fetcher)).items.length, 2);
  assert.deepEqual(urls, ['https://example.com/a', 'https://other.example/b']);

  for (const location of ['http://example.com/feed', 'https://169.254.169.254/latest', 'https://localhost/x']) {
    const toInternal = (async () => new Response(null, { status: 301, headers: { location } })) as typeof fetch;
    await assert.rejects(fetchUserFeed('https://example.com/a', toInternal), (e) => e instanceof FeedError && /not allowed/.test(e.message), location);
  }
  const loop = (async () => new Response(null, { status: 302, headers: { location: 'https://example.com/a' } })) as typeof fetch;
  await assert.rejects(fetchUserFeed('https://example.com/a', loop), /Too many redirects/);
});

test('fetchUserFeed refuses oversized, non-feed and empty responses', async () => {
  const big = (async () => new Response('x'.repeat(MAX_FEED_BYTES + 1))) as typeof fetch;
  await assert.rejects(fetchUserFeed('https://example.com/f', big), /too large/);
  const declared = (async () => new Response('x', { headers: { 'content-length': String(MAX_FEED_BYTES + 1) } })) as typeof fetch;
  await assert.rejects(fetchUserFeed('https://example.com/f', declared), /too large/);
  const html = (async () => new Response('<html><body>hi</body></html>')) as typeof fetch;
  await assert.rejects(fetchUserFeed('https://example.com/f', html), /not an RSS or Atom feed/);
  const empty = (async () => new Response(rss('E', 0))) as typeof fetch;
  await assert.rejects(fetchUserFeed('https://example.com/f', empty), /no usable posts/);
  const missing = (async () => new Response('nope', { status: 404 })) as typeof fetch;
  await assert.rejects(fetchUserFeed('https://example.com/f', missing), (e) => e instanceof FeedError && !e.retryable && e.message === 'HTTP 404');
});

test('isFeedDue: fresh for 3 hours, failures back off', () => {
  assert.equal(isFeedDue({ last_fetched_at: null, fail_count: 0 }, NOW), true);
  assert.equal(isFeedDue({ last_fetched_at: NOW - FRESH_MS + 1, fail_count: 0 }, NOW), false);
  assert.equal(isFeedDue({ last_fetched_at: NOW - FRESH_MS, fail_count: 0 }, NOW), true);
  assert.equal(isFeedDue({ last_fetched_at: NOW - RETRY_BASE_MS * 2, fail_count: 1 }, NOW), true);
  assert.equal(isFeedDue({ last_fetched_at: NOW - RETRY_BASE_MS * 2, fail_count: 2 }, NOW), false);
  assert.equal(isFeedDue({ last_fetched_at: NOW - 25 * HOUR, fail_count: 30 }, NOW), true, 'backoff is capped at a day');
});

test('feeds: sign-in, same-origin and JSON are required', { skip }, async () => {
  const { env, user } = await setup();
  const cookie = await user('a');
  assert.equal((await call(env, 'GET', '')).status, 401);
  assert.equal((await call(env, 'POST', '', { url: 'https://example.com/f' })).status, 401);
  assert.equal((await call(env, 'POST', cookie, { url: 'https://example.com/f' }, undefined, { origin: 'https://evil.example' })).status, 403);
  const noJson = await handleFeeds(
    new Request(`${ORIGIN}/api/feeds`, { method: 'POST', headers: { cookie, 'content-type': 'text/plain' }, body: '{}' }),
    env,
    async () => feedOf(),
    NOW,
  );
  assert.equal(noJson.status, 403);
  assert.equal((await call(env, 'PUT', cookie)).status, 405);
  assert.equal((await call({ ...env, DB: undefined }, 'GET', cookie)).status, 401, 'off until D1 is configured');
});

test('feeds: add, list, relabel and remove', { skip }, async () => {
  const { env, user, store } = await setup();
  const cookie = await user('a');
  const url = 'https://example.com/feed';

  assert.equal((await call(env, 'POST', cookie, { url, label: '  My\u0000 Blog ' })).status, 200);
  const list = await body(await call(env, 'GET', cookie));
  assert.equal(list.max, MAX_FEEDS);
  assert.deepEqual(list.feeds, [{ url, source: 'My Blog', label: 'My Blog', ok: true, count: 2, checkedAt: NOW }]);
  assert.deepEqual(list.items.map((i: { title: string }) => i.title), ['Post 1', 'Post 0']);
  assert.ok(list.items.every((i: { source: string }) => i.source === 'My Blog'));

  // Same address again only changes the label, and does not count twice toward the cap.
  await call(env, 'POST', cookie, { url, label: '' });
  const again = await body(await call(env, 'GET', cookie));
  assert.equal(again.feeds.length, 1);
  assert.equal(again.feeds[0].source, 'Example', 'no label falls back to the feed title');

  assert.equal(store.size, 1);
  assert.equal((await call(env, 'DELETE', cookie, { url })).status, 200);
  assert.deepEqual((await body(await call(env, 'GET', cookie))).feeds, []);
  assert.equal(store.size, 0, 'the posts are dropped with the last subscriber');
});

test('feeds: each user sees only their own feeds, and a shared feed is fetched once', { skip }, async () => {
  const { env, user, store, db } = await setup();
  const a = await user('a');
  const b = await user('b');
  let fetches = 0;
  const fetcher = async () => (fetches++, feedOf());
  const shared = 'https://example.com/shared';

  await call(env, 'POST', a, { url: shared, label: 'A name' }, fetcher);
  await call(env, 'POST', a, { url: 'https://private.example/feed' }, fetcher);
  assert.deepEqual((await body(await call(env, 'GET', b))).feeds, [], 'b sees nothing of a');

  await call(env, 'POST', b, { url: shared, label: 'B name' }, fetcher);
  assert.equal(fetches, 2, 'the second follower reuses the fresh fetch');
  const forB = await body(await call(env, 'GET', b));
  assert.deepEqual(forB.feeds.map((f: { source: string }) => f.source), ['B name']);
  const forA = await body(await call(env, 'GET', a));
  assert.deepEqual(forA.feeds.map((f: { source: string }) => f.source).sort(), ['A name', 'Example']);

  await call(env, 'DELETE', a, { url: shared });
  assert.equal(store.size, 2, 'b still follows it, so its posts stay');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM feeds WHERE url = ?').get(shared)!.n, 1);
  await call(env, 'DELETE', b, { url: shared });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM feeds WHERE url = ?').get(shared)!.n, 0);

  // Removing something you do not follow changes nothing for others.
  await call(env, 'DELETE', b, { url: 'https://private.example/feed' });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM subscriptions').get()!.n, 1);
});

test('feeds: two feeds with the same name stay distinguishable', { skip }, async () => {
  const { env, user } = await setup();
  const a = await user('a');
  await call(env, 'POST', a, { url: 'https://one.example/feed' });
  await call(env, 'POST', a, { url: 'https://two.example/feed' });
  const list = await body(await call(env, 'GET', a));
  assert.deepEqual(list.feeds.map((f: { source: string }) => f.source), ['Example', 'Example (2)']);
});

test('feeds: at most MAX_FEEDS per user', { skip }, async () => {
  const { env, user } = await setup();
  const a = await user('a');
  for (let i = 0; i < MAX_FEEDS; i++) {
    assert.equal((await call(env, 'POST', a, { url: `https://site${i}.example/feed` })).status, 200, `feed ${i}`);
  }
  const over = await call(env, 'POST', a, { url: 'https://one-too-many.example/feed' });
  assert.equal(over.status, 400);
  assert.match((await body(over)).error, /at most 20/);
  assert.equal((await call(env, 'POST', a, { url: 'https://site0.example/feed', label: 'renamed' })).status, 200, 'relabeling still works at the cap');
});

// Adding and removing is not capped by MAX_FEEDS (only feeds followed now count), yet every new address is fetched and written to KV.
test('feeds: adding and removing new addresses over and over stops at the daily limit', { skip }, async () => {
  const { env, user, db } = await setup({ FEED_ADDS_PER_USER_DAY: '3' });
  const a = await user('a');
  let fetched = 0;
  const counting = async () => {
    fetched++;
    return feedOf();
  };
  let puts = 0;
  const put = env.FEEDS.put.bind(env.FEEDS);
  env.FEEDS.put = (async (...args: Parameters<KVNamespace['put']>) => {
    puts++;
    return put(...args);
  }) as KVNamespace['put'];
  for (let i = 0; i < 3; i++) {
    const url = `https://site${i}.example/feed?x=${i}`;
    assert.equal((await call(env, 'POST', a, { url }, counting)).status, 200);
    assert.equal((await call(env, 'DELETE', a, { url })).status, 200);
  }
  const over = await call(env, 'POST', a, { url: 'https://site9.example/feed?x=9' }, counting);
  assert.equal(over.status, 429);
  assert.match((await body(over)).error, /too many new feeds today/);
  assert.equal(fetched, 3, 'the Worker fetched nothing for the refused request');
  assert.equal(puts, 3);
  assert.equal(db.prepare("SELECT n FROM feed_usage WHERE user_id = 'a'").get()!.n, 3);
  // The next UTC day starts again (the test session only lasts an hour, so it is extended).
  db.prepare('UPDATE sessions SET expires_at = ?').run(NOW + 3 * 24 * HOUR);
  assert.equal((await call(env, 'POST', a, { url: 'https://site9.example/feed?x=9' }, counting, {}, NOW + 24 * HOUR)).status, 200);
});

test('feeds: a feed that is already stored and fresh costs nothing, even at the limit', { skip }, async () => {
  const { env, user, db } = await setup({ FEED_ADDS_PER_USER_DAY: '1' });
  const a = await user('a');
  const b = await user('b');
  const url = 'https://example.com/feed';
  assert.equal((await call(env, 'POST', a, { url })).status, 200);
  assert.equal((await call(env, 'POST', a, { url: 'https://other.example/feed' })).status, 429);
  assert.equal((await call(env, 'POST', a, { url, label: 'renamed' })).status, 200, 'relabelling a fresh feed needs no fetch');
  assert.equal((await call(env, 'POST', b, { url })).status, 200, 'a second follower reuses the stored feed');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM feed_usage WHERE user_id = 'b'").get()!.n, 0);
});

test('feeds: a failed fetch counts too, and the site limit stops everyone without charging the refused user', { skip }, async () => {
  const { env, user, db } = await setup({ FEED_ADDS_SITE_DAY: '2' });
  const a = await user('a');
  const b = await user('b');
  const c = await user('c');
  const failing = async (): Promise<UserFeed> => {
    throw new FeedError('HTTP 404', false);
  };
  assert.equal((await call(env, 'POST', a, { url: 'https://gone.example/feed' }, failing)).status, 400);
  assert.equal((await call(env, 'POST', b, { url: 'https://example.com/feed' })).status, 200);
  const refused = await call(env, 'POST', c, { url: 'https://another.example/feed' });
  assert.equal(refused.status, 429);
  assert.match((await body(refused)).error, /cannot be added right now/);
  assert.deepEqual(db.prepare('SELECT user_id, n FROM feed_usage ORDER BY user_id').all().map((r) => ({ ...r })), [
    { user_id: '*', n: 2 },
    { user_id: 'a', n: 1 },
    { user_id: 'b', n: 1 },
    { user_id: 'c', n: 0 },
  ]);
});

test('feeds: the default limits leave room to fill the cap in one sitting', () => {
  assert.ok(FEED_ADDS_PER_USER_DAY > MAX_FEEDS);
  assert.ok(FEED_ADDS_SITE_DAY >= FEED_ADDS_PER_USER_DAY);
});

test('feeds: a bad address or an unreadable feed is rejected and nothing is saved', { skip }, async () => {
  const { env, user, db } = await setup();
  const a = await user('a');
  assert.equal((await call(env, 'POST', a, { url: 'http://example.com/feed' })).status, 400);
  assert.equal((await call(env, 'POST', a, { url: 'https://127.0.0.1/feed' })).status, 400);
  assert.equal((await call(env, 'POST', a, {})).status, 400);
  const failing = async (): Promise<UserFeed> => {
    throw new FeedError('HTTP 404', false);
  };
  const res = await call(env, 'POST', a, { url: 'https://example.com/gone' }, failing);
  assert.equal(res.status, 400);
  assert.match((await body(res)).error, /Could not read that feed: HTTP 404/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM subscriptions').get()!.n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM feeds').get()!.n, 0);
});

test('refreshUserFeed refreshes the most overdue followed feed, one per run', { skip }, async () => {
  const { env, user, db } = await setup();
  const a = await user('a');
  await call(env, 'POST', a, { url: 'https://one.example/feed' });
  await call(env, 'POST', a, { url: 'https://two.example/feed' });
  const calls: string[] = [];
  const fetcher = async (url: string) => (calls.push(url), feedOf('Refreshed'));

  assert.equal(await refreshUserFeed(env, fetcher, NOW + HOUR), null, 'still fresh');
  db.prepare('UPDATE feeds SET last_fetched_at = ? WHERE url = ?').run(NOW - 5 * HOUR, 'https://two.example/feed');
  assert.equal(await refreshUserFeed(env, fetcher, NOW + HOUR), 'https://two.example/feed');
  assert.deepEqual(calls, ['https://two.example/feed']);
  assert.equal(db.prepare('SELECT title FROM feeds WHERE url = ?').get('https://two.example/feed')!.title, 'Refreshed');
  assert.equal(await refreshUserFeed(env, fetcher, NOW + HOUR), null);
});

test('refreshUserFeed backs off a failing feed and skips feeds nobody follows', { skip }, async () => {
  const { env, user, db } = await setup();
  const a = await user('a');
  const url = 'https://one.example/feed';
  await call(env, 'POST', a, { url });
  const failing = async (): Promise<UserFeed> => {
    throw new FeedError('HTTP 500', true);
  };
  const later = NOW + 4 * HOUR;
  assert.equal(await refreshUserFeed(env, failing, later), url);
  const row = db.prepare('SELECT fail_count, error FROM feeds WHERE url = ?').get(url)!;
  assert.deepEqual({ ...row }, { fail_count: 1, error: 'HTTP 500' });
  assert.equal(await refreshUserFeed(env, failing, later + 10 * 60 * 1000), null, 'backing off');
  const list = await body(await call(env, 'GET', a));
  assert.equal(list.feeds[0].ok, false);
  assert.equal(list.feeds[0].error, 'HTTP 500');
  assert.equal(list.feeds[0].count, 2, 'the last good posts are kept');

  await call(env, 'DELETE', a, { url });
  db.prepare('INSERT INTO feeds (url, last_fetched_at, fail_count, item_count) VALUES (?, NULL, 0, 0)').run('https://orphan.example/feed');
  assert.equal(await refreshUserFeed(env, async () => feedOf(), later + HOUR * 30), null, 'a feed nobody follows is not fetched');
});

test('adding a feed: an upload that never ends is refused after a bounded read and no feed is fetched', { skip }, async () => {
  const { env, user } = await setup();
  const cookie = await user('u1');
  const { seen, request } = endlessUpload(`${ORIGIN}/api/feeds`, { 'content-type': 'application/json', cookie });
  let fetched = 0;
  const res = await handleFeeds(request, env, async () => (fetched++, feedOf()), NOW);
  assert.equal(res.status, 400);
  assert.deepEqual(await body(res), { error: 'body too large' });
  assert.equal(seen.cancelled, true);
  assert.ok(seen.pulled <= 16, `read ${seen.pulled} KB of an endless body`);
  assert.equal(fetched, 0);
});

test('fetchUserFeed keeps the newest posts of a feed that is too long to parse and reads nothing past them', async () => {
  // 3,000 posts is about 400 KB: under the download cap, far over what is parsed. The last one is dated newest, so it only
  // shows up if the whole text was parsed.
  const old = (i: number) => `<item><title>Post ${i}</title><link>https://example.com/p${i}</link><pubDate>Tue, 20 Oct 2026 10:00:00 GMT</pubDate><description>${'text '.repeat(20)}</description></item>`;
  const last = '<item><title>Last</title><link>https://example.com/last</link><pubDate>Fri, 30 Oct 2026 10:00:00 GMT</pubDate></item>';
  const text = `<?xml version="1.0"?><rss version="2.0"><channel><title>Long</title>${Array.from({ length: 3000 }, (_, i) => old(i)).join('')}${last}</channel></rss>`;
  assert.ok(text.length > 300_000 && text.length < MAX_FEED_BYTES);
  const feed = await fetchUserFeed('https://example.com/f', (async () => new Response(text)) as typeof fetch);
  assert.equal(feed.title, 'Long');
  assert.equal(feed.items.length, 50);
  assert.ok(feed.items.every((i) => i.link !== 'https://example.com/last'));
});

test('fetchUserFeed says so when the first 100 KB of a feed holds no complete post', async () => {
  const text = `<?xml version="1.0"?><rss version="2.0"><channel><title>T</title><description>${'x'.repeat(150_000)}</description><item><title>A</title><link>https://example.com/a</link></item></channel></rss>`;
  await assert.rejects(fetchUserFeed('https://example.com/f', (async () => new Response(text)) as typeof fetch), (e) => e instanceof FeedError && !e.retryable && /no complete post to keep/.test(e.message));
});

test('refreshUserFeed writes the attempt down before it fetches, and a successful read replaces it', { skip }, async () => {
  const { env, user, db } = await setup();
  const a = await user('a');
  const url = 'https://one.example/feed';
  await call(env, 'POST', a, { url });
  db.prepare('UPDATE feeds SET last_fetched_at = ? WHERE url = ?').run(NOW - 5 * HOUR, url);
  const now = NOW + HOUR;
  let during: unknown;
  await refreshUserFeed(env, async () => {
    during = { ...db.prepare('SELECT last_fetched_at, fail_count, error FROM feeds WHERE url = ?').get(url)! };
    return feedOf('Refreshed');
  }, now);
  assert.deepEqual(during, { last_fetched_at: now, fail_count: 1, error: CRASH_ERROR });
  assert.deepEqual({ ...db.prepare('SELECT last_fetched_at, fail_count, error FROM feeds WHERE url = ?').get(url)! }, { last_fetched_at: now, fail_count: 0, error: null });
});

test('refreshUserFeed: a feed whose read never finishes does not keep the other feeds waiting', { skip }, async () => {
  const { env, user, db } = await setup();
  const a = await user('a');
  await call(env, 'POST', a, { url: 'https://hostile.example/feed' });
  await call(env, 'POST', a, { url: 'https://fine.example/feed' });
  // The hostile feed is the most overdue; the run that reads it is killed (here: never resolves) before it can record anything.
  db.prepare('UPDATE feeds SET last_fetched_at = ? WHERE url = ?').run(NOW - 9 * HOUR, 'https://hostile.example/feed');
  db.prepare('UPDATE feeds SET last_fetched_at = ? WHERE url = ?').run(NOW - 5 * HOUR, 'https://fine.example/feed');
  const first = NOW + HOUR;
  void refreshUserFeed(env, () => new Promise<UserFeed>(() => undefined), first);
  await new Promise((resolve) => setTimeout(resolve, 20));

  const seen: string[] = [];
  const fetcher = async (url: string) => (seen.push(url), feedOf());
  assert.equal(await refreshUserFeed(env, fetcher, first + 5 * 60 * 1000), 'https://fine.example/feed', 'the next run moves on');
  assert.deepEqual(seen, ['https://fine.example/feed']);
  const hostile = db.prepare('SELECT fail_count, error FROM feeds WHERE url = ?').get('https://hostile.example/feed')!;
  assert.deepEqual({ ...hostile }, { fail_count: 1, error: CRASH_ERROR });
  // It is tried again later, and each run that dies makes it wait longer.
  assert.equal(await refreshUserFeed(env, fetcher, first + 20 * 60 * 1000), null, 'still backing off');
});
