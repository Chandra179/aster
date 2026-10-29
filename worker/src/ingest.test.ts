import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runIngest, renderRss, MAX_TOTAL_ITEMS, RSS_ITEMS, CACHE_VERSION, CACHE_TTL_MS, KEY, ATTEMPT_KEY, CRASH_ERROR, type Env, type StoredState } from './ingest.ts';
import { FeedError, type FeedItem, type Source } from '../../src/lib/feeds.ts';

const sources: Source[] = [
  { name: 'A', siteUrl: 'https://a.example', feedUrl: 'https://a.example/feed' },
  { name: 'B', siteUrl: 'https://b.example', feedUrl: 'https://b.example/feed' },
  { name: 'C', siteUrl: 'https://c.example', feedUrl: 'https://c.example/feed' },
  { name: 'NoFeed', siteUrl: 'https://n.example', feedUrl: null },
];

function fakeKv(initial?: StoredState) {
  const store = new Map<string, string>();
  if (initial) store.set(KEY, JSON.stringify(initial));
  let writes = 0;
  const kv = {
    get: async (key: string) => (store.has(key) ? JSON.parse(store.get(key)!) : null),
    put: async (key: string, value: string) => {
      writes += 1;
      store.set(key, value);
    },
  };
  return { kv, writes: () => writes };
}

function envWith(kv: unknown): Env {
  return { FEEDS: kv as KVNamespace, ASSETS: {} as Fetcher, SITE_URL: 'https://site.example' };
}

const item = (source: string, title: string, date: string): FeedItem => ({
  source,
  title,
  link: `https://${source.toLowerCase()}.example/${title}`,
  date: new Date(date),
  summary: `${title} summary`,
});

const T0 = new Date('2026-10-28T12:00:00Z');
const after = (ms: number) => new Date(T0.getTime() + ms);
const MIN = 60_000;
const HOUR = 60 * MIN;

test('each run fetches one source, with one write per KV key', async () => {
  const { kv, writes } = fakeKv();
  const called: string[] = [];
  const fetcher = async (s: Source) => {
    called.push(s.name);
    return [item(s.name, 'post', '2026-10-20T00:00:00Z')];
  };

  const state = await runIngest(envWith(kv), sources, fetcher, T0);

  assert.deepEqual(called, ['A']);
  assert.equal(writes(), 4, 'four KV writes per run: the attempt note, the state, and the ready-made /reads.json and /reads-head.json');
  assert.equal(state.reads.items.length, 1);
});

test('runs work through every source once, then stop while the cache is fresh', async () => {
  const { kv, writes } = fakeKv();
  const calls: string[] = [];
  const fetcher = async (s: Source) => {
    calls.push(s.name);
    return [];
  };
  for (let run = 0; run < 5; run++) await runIngest(envWith(kv), sources, fetcher, after(run * 5 * MIN));

  assert.deepEqual(calls, ['A', 'B', 'C']);
  assert.equal(writes(), 12, 'no KV write once every source is cached');
});

test('a source is fetched again once its 6 hour cache expires, oldest first', async () => {
  const { kv } = fakeKv();
  const calls: string[] = [];
  const fetcher = async (s: Source) => {
    calls.push(s.name);
    return [];
  };
  for (let run = 0; run < 3; run++) await runIngest(envWith(kv), sources, fetcher, after(run * MIN));
  await runIngest(envWith(kv), sources, fetcher, after(CACHE_TTL_MS - MIN));
  assert.equal(calls.length, 3, 'still cached just before the cache time');
  await runIngest(envWith(kv), sources, fetcher, after(CACHE_TTL_MS));
  await runIngest(envWith(kv), sources, fetcher, after(CACHE_TTL_MS + 5 * MIN));
  assert.deepEqual(calls, ['A', 'B', 'C', 'A', 'B']);
});

test("a failed fetch keeps that source's last good items and records the error", async () => {
  const { kv } = fakeKv();
  await runIngest(envWith(kv), sources, async (s) => [item(s.name, 'old', '2026-10-01T00:00:00Z')], T0);
  const state = await runIngest(envWith(kv), sources, async () => {
    throw new Error('HTTP 503');
  }, after(MIN));

  const b = state.reads.sources.find((s) => s.source === 'B');
  assert.equal(b?.ok, false);
  assert.equal(b?.error, 'HTTP 503');

  const a = state.reads.sources.find((s) => s.source === 'A');
  assert.equal(a?.ok, true, 'A was not fetched this run, so its last result stands');
  assert.equal(a?.count, 1);
  assert.ok(state.reads.items.some((i) => i.title === 'old'));
});

test('a failing source keeps its old items and is retried after 15 minutes, not before', async () => {
  const { kv } = fakeKv();
  const ok = async (s: Source) => [item(s.name, 'old', '2026-10-01T00:00:00Z')];
  for (let run = 0; run < 3; run++) await runIngest(envWith(kv), sources, ok, after(run * MIN));

  const calls: string[] = [];
  const failing = async (s: Source) => {
    calls.push(s.name);
    throw new Error('HTTP 503');
  };
  // A expires first, at the cache time, and fails.
  const state = await runIngest(envWith(kv), sources, failing, after(CACHE_TTL_MS));
  const a = state.reads.sources.find((s) => s.source === 'A');
  assert.equal(a?.ok, false);
  assert.equal(a?.error, 'HTTP 503');
  assert.equal(a?.count, 1, 'previous items are kept');
  assert.ok(state.reads.items.some((i) => i.title === 'old'));

  // B expires one minute later, so it is next. Then nothing is due until A's 15 minute retry.
  await runIngest(envWith(kv), sources, failing, after(CACHE_TTL_MS + 2 * MIN));
  await runIngest(envWith(kv), sources, failing, after(CACHE_TTL_MS + 3 * MIN));
  await runIngest(envWith(kv), sources, failing, after(CACHE_TTL_MS + 5 * MIN));
  assert.deepEqual(calls, ['A', 'B', 'C'], 'A is not retried inside 15 minutes');
  await runIngest(envWith(kv), sources, failing, after(CACHE_TTL_MS + 16 * MIN));
  assert.equal(calls[3], 'A');
});

test('a permanent failure (404) is not retried after 15 minutes, only after the cache time', async () => {
  const { kv } = fakeKv();
  const calls: string[] = [];
  const gone = async (s: Source) => {
    calls.push(s.name);
    throw new FeedError('HTTP 404', false);
  };
  await runIngest(envWith(kv), [sources[0]], gone, T0);
  await runIngest(envWith(kv), [sources[0]], gone, after(20 * MIN));
  assert.equal(calls.length, 1);
  await runIngest(envWith(kv), [sources[0]], gone, after(CACHE_TTL_MS));
  assert.equal(calls.length, 2);
});

test('a source cached under an older code version is fetched again, and records how many posts the feed listed', async () => {
  const { kv } = fakeKv();
  const calls: string[] = [];
  const fetcher = async (s: Source) => {
    calls.push(s.name);
    return [item(s.name, 'p1', '2026-10-01T00:00:00Z'), item(s.name, 'p2', '2026-10-02T00:00:00Z')];
  };
  const one = [sources[0]];
  const first = await runIngest(envWith(kv), one, fetcher, T0);
  assert.equal(first.sources.A.fetched, 2);
  assert.equal(first.reads.sources[0].fetched, 2);
  await runIngest(envWith(kv), one, fetcher, after(MIN));
  assert.equal(calls.length, 1, 'same version, still cached');
  const old = { ...first, sources: { A: { ...first.sources.A, version: CACHE_VERSION - 1 } } };
  const { kv: kv2 } = fakeKv(old);
  await runIngest(envWith(kv2), one, fetcher, after(2 * MIN));
  assert.equal(calls.length, 2, 'older version is re-fetched at once');
});

test('a changed feed URL is fetched at once even though the old one was cached', async () => {
  const { kv } = fakeKv();
  const calls: string[] = [];
  const fetcher = async (s: Source) => {
    calls.push(`${s.name}:${s.feedUrl}`);
    return [];
  };
  const one = [sources[0]];
  await runIngest(envWith(kv), one, fetcher, T0);
  await runIngest(envWith(kv), [{ ...sources[0], feedUrl: 'https://a.example/new' }], fetcher, after(MIN));
  assert.deepEqual(calls, ['A:https://a.example/feed', 'A:https://a.example/new']);
});

test('sources without a feed URL are reported, not fetched', async () => {
  const { kv } = fakeKv();
  const state = await runIngest(envWith(kv), sources, async () => []);
  const none = state.reads.sources.find((s) => s.source === 'NoFeed');
  assert.equal(none?.ok, false);
  assert.equal(none?.error, 'No feed URL configured');
});

test('merged items are sorted newest first across sources', async () => {
  const { kv } = fakeKv();
  await runIngest(envWith(kv), sources, async () => [item('A', 'a-old', '2026-10-01T00:00:00Z')], T0);
  const state = await runIngest(envWith(kv), sources, async () => [item('B', 'b-new', '2026-10-25T00:00:00Z')], after(MIN));
  assert.deepEqual(state.reads.items.map((i) => i.title), ['b-new', 'a-old']);
});

test('posts a feed no longer lists stay in the archive, and a repeated post is not duplicated', async () => {
  const { kv } = fakeKv();
  const one = [sources[0]];
  await runIngest(envWith(kv), one, async (s) => [item(s.name, 'p1', '2026-10-01T00:00:00Z'), item(s.name, 'p2', '2026-10-02T00:00:00Z')], T0);
  const state = await runIngest(envWith(kv), one, async (s) => [item(s.name, 'p2', '2026-10-02T00:00:00Z'), item(s.name, 'p3', '2026-10-03T00:00:00Z')], after(CACHE_TTL_MS));
  assert.deepEqual(state.reads.items.map((i) => i.title), ['p3', 'p2', 'p1']);
});

test('the archive is capped at 100 per source and 1000 overall, newest kept, and RSS lists 50', async () => {
  const many = (s: string, n: number) =>
    Array.from({ length: n }, (_, k) => item(s, `p${k}`, new Date(Date.UTC(2026, 0, 1) + k * 3600_000).toISOString()));
  const names = Array.from({ length: 12 }, (_, k) => `S${k}`);
  const list: Source[] = names.map((n) => ({ name: n, siteUrl: `https://${n}.example`, feedUrl: `https://${n}.example/feed` }));
  const { kv } = fakeKv();
  let state!: StoredState;
  for (let k = 0; k < 12; k++) state = await runIngest(envWith(kv), list, async (s) => many(s.name, 150), after(k * MIN));
  assert.equal(state.reads.sources[0].count <= 100, true);
  assert.equal(state.reads.items.length, MAX_TOTAL_ITEMS);
  const stored = Object.values(state.sources).reduce((n, s) => n + s.items.length, 0);
  assert.equal(stored, MAX_TOTAL_ITEMS, 'per-source archive is trimmed to the same set');
  assert.equal((state.rss.match(/<item>/g) ?? []).length, RSS_ITEMS);
});

test('a source whose read never finished is recorded as failed and the next run moves on to another source', async () => {
  const { kv } = fakeKv();
  const calls: string[] = [];
  const fetcher = async (s: Source) => {
    calls.push(s.name);
    return [item(s.name, 'p', '2026-10-01T00:00:00Z')];
  };
  await runIngest(envWith(kv), sources, fetcher, T0);
  // The next run starts reading B and dies (out of CPU time): the note is written, nothing else is.
  await kv.put(ATTEMPT_KEY, JSON.stringify({ sources: ['B'], at: after(MIN).toISOString() }));
  const state = await runIngest(envWith(kv), sources, fetcher, after(2 * MIN));
  const b = state.reads.sources.find((s) => s.source === 'B');
  assert.equal(b?.ok, false);
  assert.equal(b?.error, CRASH_ERROR);
  assert.deepEqual(calls, ['A', 'C'], 'B is skipped; C is read instead');
  await runIngest(envWith(kv), sources, fetcher, after(10 * MIN));
  assert.deepEqual(calls, ['A', 'C'], 'B is not picked again until its cache time is up');
});

test('a finished read leaves a note that does not mark the source as failed', async () => {
  const { kv } = fakeKv();
  await runIngest(envWith(kv), sources, async (s) => [item(s.name, 'p', '2026-10-01T00:00:00Z')], T0);
  const state = await runIngest(envWith(kv), sources, async (s) => [item(s.name, 'p', '2026-10-01T00:00:00Z')], after(MIN));
  assert.equal(state.reads.sources.find((s) => s.source === 'A')?.ok, true);
  assert.equal(state.reads.sources.find((s) => s.source === 'B')?.ok, true);
});

test('renderRss escapes markup and includes the site link', () => {
  const xml = renderRss(
    [{ source: 'X', title: 'Tom & <Jerry>', link: 'https://x.example/a?b=1&c=2', date: '2026-10-20T00:00:00.000Z', summary: 'say "hi"' }],
    'https://site.example',
    new Date('2026-10-28T12:00:00Z'),
  );
  assert.ok(xml.includes('<title>X: Tom &amp; &lt;Jerry&gt;</title>'));
  assert.ok(xml.includes('<link>https://x.example/a?b=1&amp;c=2</link>'));
  assert.ok(xml.includes('say &quot;hi&quot;'));
  assert.ok(xml.includes('<link>https://site.example/</link>'));
});

test('the stored state holds each post once: the list and feed are built from it, not kept inside it', async () => {
  const store = new Map<string, string>();
  const kv = { get: async (k: string) => (store.has(k) ? JSON.parse(store.get(k)!) : null), put: async (k: string, v: string) => void store.set(k, v) };
  await runIngest(envWith(kv), sources, async (s) => [item(s.name, 'post', '2026-10-20T00:00:00Z')], T0);
  const saved = JSON.parse(store.get(KEY)!);
  assert.deepEqual(Object.keys(saved).sort(), ['sources'], 'no copy of the list and no feed text in the stored state');
  assert.equal(JSON.parse(store.get('reads-json')!).items.length, 1);
  assert.equal(JSON.parse(store.get('reads-head')!).items.length, 1);
  // A run that reads nothing still returns the list, built from the stored per-source state.
  const idle = await runIngest(envWith(kv), [sources[0]], async () => [], after(MIN));
  assert.equal(idle.reads.items.length, 1);
  assert.equal(idle.reads.sources[0].count, 1);
});

test('two sources that each ran out of time in turn are both recorded once a run finishes', async () => {
  const { kv } = fakeKv();
  const calls: string[] = [];
  const fetcher = async (s: Source) => {
    calls.push(s.name);
    return [item(s.name, 'p', '2026-10-01T00:00:00Z')];
  };
  await runIngest(envWith(kv), sources, fetcher, T0); // A is read and saved
  // Run 2 picks B and dies. Run 3 skips B, picks C and dies as well: only the notes were written.
  await kv.put(ATTEMPT_KEY, JSON.stringify({ sources: { B: after(MIN).toISOString() } }));
  await kv.put(ATTEMPT_KEY, JSON.stringify({ sources: { B: after(MIN).toISOString(), C: after(2 * MIN).toISOString() } }));
  const state = await runIngest(envWith(kv), sources, fetcher, after(3 * MIN));
  assert.equal(state.reads.sources.find((s) => s.source === 'B')?.error, CRASH_ERROR);
  assert.equal(state.reads.sources.find((s) => s.source === 'C')?.error, CRASH_ERROR);
  assert.deepEqual(calls, ['A'], 'neither is read again at once');
});

test('a run that dies after skipping a source keeps that source in the note for the next run', async () => {
  const { kv } = fakeKv();
  const fetcher = async (s: Source) => [item(s.name, 'p', '2026-10-01T00:00:00Z')];
  await runIngest(envWith(kv), sources, fetcher, T0);
  await kv.put(ATTEMPT_KEY, JSON.stringify({ sources: ['B'], at: after(MIN).toISOString() }));
  // This run marks B in memory, writes the note, then dies while reading C.
  const dying = async (s: Source) => {
    throw new Error('stand-in for running out of CPU time');
  };
  let note = '';
  const spy = { get: kv.get, put: async (k: string, v: string) => { if (k === ATTEMPT_KEY) note = v; if (note === '' || k === ATTEMPT_KEY) await kv.put(k, v); else throw new Error('died'); } };
  await runIngest(envWith(spy), sources, dying, after(2 * MIN)).catch(() => null);
  const kept = JSON.parse(note).sources;
  assert.ok('B' in kept && 'C' in kept, 'B stays in the note beside C');
});
