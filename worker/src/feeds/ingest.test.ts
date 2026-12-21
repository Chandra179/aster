import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Env } from '../env.ts';
import { ATTEMPT_KEY, CACHE_VERSION, runIngest, type IngestResult } from './ingest.ts';
import { CACHE_TTL_MS, CRASH_ERROR, MAX_TTL_MS, MIN_TTL_MS, refreshAfterMs, RETRY_AFTER_MS } from './refresh.ts';
import { renderRss } from './rss.ts';
import { HEAD_KEY, HEAD_PER_SOURCE, KEY, LIST_ITEMS, MAX_ITEMS_PER_SOURCE, parseAggregate, READS_KEY, serializeAggregate, type SourceMeta } from './store.ts';
import { FeedError, type FeedItem, type Source, type Validators } from '../../../src/lib/feeds/feeds.ts';

const sources: Source[] = [
  { name: 'A', siteUrl: 'https://a.example', feedUrl: 'https://a.example/feed' },
  { name: 'B', siteUrl: 'https://b.example', feedUrl: 'https://b.example/feed' },
  { name: 'C', siteUrl: 'https://c.example', feedUrl: 'https://c.example/feed' },
  { name: 'NoFeed', siteUrl: 'https://n.example', feedUrl: null },
];

function fakeKv(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  let writes = 0;
  const kv = {
    get: async (key: string, type?: string) => {
      if (!store.has(key)) return null;
      return type === 'text' || type === undefined ? store.get(key)! : JSON.parse(store.get(key)!);
    },
    put: async (key: string, value: string) => {
      writes += 1;
      store.set(key, value);
    },
  };
  return { kv, store, writes: () => writes };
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
const find = (state: IngestResult, name: string) => state.sources.find((s) => s.source === name);

test('each run fetches one source, with one write per KV key', async () => {
  const { kv, writes } = fakeKv();
  const called: string[] = [];
  const fetcher = async (s: Source) => {
    called.push(s.name);
    return [item(s.name, 'post', '2026-10-20T00:00:00Z')];
  };

  const state = await runIngest(envWith(kv), sources, fetcher, T0);

  assert.deepEqual(called, ['A']);
  assert.equal(writes(), 4, 'four KV writes per run: the attempt note, the two lists the page loads, and the state');
  assert.equal(state.posts().length, 1);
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

test('removing a source republishes both lists even when no feed is due', async () => {
  const { kv, store, writes } = fakeKv();
  const original = sources.slice(0, 2);
  for (let run = 0; run < original.length; run++) {
    await runIngest(envWith(kv), original, async (s) => [item(s.name, 'post', T0.toISOString())], after(run * MIN));
  }
  const before = writes();
  const kept = [sources[0]];
  const noFetch = async (): Promise<FeedItem[]> => assert.fail('fresh feeds must not be fetched');
  await runIngest(envWith(kv), kept, noFetch, after(2 * MIN));
  for (const key of [READS_KEY, HEAD_KEY]) {
    const body = JSON.parse(store.get(key)!);
    assert.deepEqual(body.sources.map((s: { source: string }) => s.source), ['A']);
    assert.deepEqual(body.items.map((i: { source: string }) => i.source), ['A']);
  }
  assert.deepEqual([...parseAggregate(store.get(KEY)!)!.lines.keys()], ['A']);
  assert.equal(writes() - before, 3, 'the two lists and state are updated once');
  await runIngest(envWith(kv), kept, noFetch, after(3 * MIN));
  assert.equal(writes() - before, 3, 'an unchanged source list adds no idle writes');
});

test('legacy state republishes stale lists after removed sources were already pruned', async () => {
  const { kv, store } = fakeKv();
  const original = sources.slice(0, 2);
  for (let run = 0; run < original.length; run++) {
    await runIngest(envWith(kv), original, async (s) => [item(s.name, 'post', T0.toISOString())], after(run * MIN));
  }
  const stored = parseAggregate(store.get(KEY)!)!;
  // Older code could prune B from the aggregate without rebuilding either published list.
  store.set(KEY, serializeAggregate({}, [stored.lines.get('A')!]));
  await runIngest(envWith(kv), [sources[0]], async () => assert.fail('no feed is due'), after(2 * MIN));
  for (const key of [READS_KEY, HEAD_KEY]) {
    assert.deepEqual(JSON.parse(store.get(key)!).sources.map((s: { source: string }) => s.source), ['A']);
  }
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

  const b = find(state, 'B');
  assert.equal(b?.ok, false);
  assert.equal(b?.error, 'HTTP 503');

  const a = find(state, 'A');
  assert.equal(a?.ok, true, 'A was not fetched this run, so its last result stands');
  assert.equal(a?.count, 1);
  assert.ok(state.posts().some((i) => i.title === 'old'));
});

test('a failing source keeps its old items and is retried after an hour, not before', async () => {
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
  const a = find(state, 'A');
  assert.equal(a?.ok, false);
  assert.equal(a?.error, 'HTTP 503');
  assert.equal(a?.count, 1, 'previous items are kept');
  assert.ok(state.posts().some((i) => i.title === 'old'));

  // B expires one minute later, so it is next. Then nothing is due until A's retry.
  await runIngest(envWith(kv), sources, failing, after(CACHE_TTL_MS + 2 * MIN));
  await runIngest(envWith(kv), sources, failing, after(CACHE_TTL_MS + 3 * MIN));
  await runIngest(envWith(kv), sources, failing, after(CACHE_TTL_MS + 15 * MIN));
  assert.deepEqual(calls, ['A', 'B', 'C'], 'A is not retried inside the retry time');
  await runIngest(envWith(kv), sources, failing, after(CACHE_TTL_MS + RETRY_AFTER_MS + MIN));
  assert.equal(calls[3], 'A');
});

test('a permanent failure (404) is not retried after the retry time, only after the cache time', async () => {
  const { kv } = fakeKv();
  const calls: string[] = [];
  const gone = async (s: Source) => {
    calls.push(s.name);
    throw new FeedError('HTTP 404', false);
  };
  await runIngest(envWith(kv), [sources[0]], gone, T0);
  await runIngest(envWith(kv), [sources[0]], gone, after(RETRY_AFTER_MS + 20 * MIN));
  assert.equal(calls.length, 1);
  await runIngest(envWith(kv), [sources[0]], gone, after(CACHE_TTL_MS));
  assert.equal(calls.length, 2);
});

test('a transient 503 waits for Retry-After even if it is shorter than the cache time', async () => {
  const { kv } = fakeKv();
  const env = envWith(kv);
  const one = [sources[0]];
  const wait = 120 * MIN;
  let calls = 0;
  const failing = async () => {
    calls += 1;
    throw new FeedError('HTTP 503', true, wait);
  };
  await runIngest(env, one, failing, T0);
  await runIngest(env, one, failing, after(RETRY_AFTER_MS));
  await runIngest(env, one, failing, after(wait - MIN));
  assert.equal(calls, 1);
  await runIngest(env, one, failing, after(wait));
  assert.equal(calls, 2);
});

test('a source cached under an older code version is fetched again, and records how many posts the feed listed', async () => {
  const { kv, store } = fakeKv();
  const calls: string[] = [];
  const fetcher = async (s: Source) => {
    calls.push(s.name);
    return [item(s.name, 'p1', '2026-10-01T00:00:00Z'), item(s.name, 'p2', '2026-10-02T00:00:00Z')];
  };
  const one = [sources[0]];
  const first = await runIngest(envWith(kv), one, fetcher, T0);
  assert.equal(first.sources[0].fetched, 2);
  await runIngest(envWith(kv), one, fetcher, after(MIN));
  assert.equal(calls.length, 1, 'same version, still cached');
  const stored = parseAggregate(store.get(KEY)!)!;
  stored.lines.get('A')!.meta.version = CACHE_VERSION - 1;
  store.set(KEY, serializeAggregate(stored.header, [...stored.lines.values()]));
  await runIngest(envWith(kv), one, fetcher, after(2 * MIN));
  assert.equal(calls.length, 2, 'older version is re-fetched at once');
});

// Rewinds one source's stored line to an older code version, as a deploy that bumps CACHE_VERSION would leave it.
function ageVersion(store: Map<string, string>, name: string, edit: (meta: SourceMeta) => void = () => {}) {
  const stored = parseAggregate(store.get(KEY)!)!;
  const meta = stored.lines.get(name)!.meta;
  meta.version = CACHE_VERSION - 1;
  edit(meta);
  store.set(KEY, serializeAggregate(stored.header, [...stored.lines.values()]));
}

test('after a version bump, posts the feed no longer lists are sorted into topics again', async () => {
  const { kv, store } = fakeKv();
  const one = [{ ...sources[0], category: 'Fallback' }];
  const stale = { ...item('A', 'Rust compiler internals', '2026-10-01T00:00:00Z'), categories: ['Old'], by: 'rules' as const };
  const aiPlaced = { ...item('A', 'Quiet announcement', '2026-10-02T00:00:00Z'), categories: ['Security'], by: 'ai' as const };
  const aiOverruled = { ...item('A', 'Rust compiler internals again', '2026-10-03T00:00:00Z'), categories: ['Security'], by: 'ai' as const };
  const unmatched = { ...item('A', 'Nothing to match', '2026-10-04T00:00:00Z'), categories: ['Old'], by: 'rules' as const };
  await runIngest(envWith(kv), one, async () => [stale, aiPlaced, aiOverruled, unmatched], T0);
  ageVersion(store, 'A');

  const state = await runIngest(envWith(kv), one, async (s) => [item(s.name, 'Brand new', '2026-10-20T00:00:00Z')], after(MIN));

  const byTitle = new Map(state.posts().map((p) => [p.title, p]));
  assert.deepEqual(byTitle.get('Rust compiler internals')!.categories, ['Languages'], 'a clear rules match replaces the old topics');
  assert.equal(byTitle.get('Rust compiler internals')!.by, 'rules');
  assert.deepEqual(byTitle.get('Quiet announcement')!.categories, ['Security'], 'an AI answer stands when the rules are unsure');
  assert.equal(byTitle.get('Quiet announcement')!.by, 'ai');
  assert.deepEqual(byTitle.get('Rust compiler internals again')!.categories, ['Languages'], 'a clear rules match beats an earlier AI answer');
  assert.deepEqual(byTitle.get('Nothing to match')!.categories, ['Fallback'], 'a post nothing matches takes the blog label');
  assert.equal(byTitle.get('Nothing to match')!.by, 'label');
  assert.equal(byTitle.get('Brand new')!.categories, undefined, 'a post the feed still lists is the fresh copy, not re-sorted here');
});

test('a failed read after a version bump still sorts the kept posts again', async () => {
  const { kv, store } = fakeKv();
  const one = [sources[0]];
  await runIngest(envWith(kv), one, async () => [{ ...item('A', 'Rust compiler internals', '2026-10-01T00:00:00Z'), categories: ['Old'], by: 'rules' as const }], T0);
  ageVersion(store, 'A', (meta) => {
    meta.ok = false;
    meta.checkedAt = T0.toISOString();
  });

  // A failing source keeps its own schedule: not due until its retry time, then the failure records the sorted posts.
  let calls = 0;
  const failing = async (): Promise<FeedItem[]> => {
    calls += 1;
    throw new FeedError('down', true);
  };
  await runIngest(envWith(kv), one, failing, after(MIN));
  assert.equal(calls, 0, 'a version bump alone does not re-read a failing source early');
  const state = await runIngest(envWith(kv), one, failing, after(RETRY_AFTER_MS + MIN));

  assert.equal(calls, 1);
  assert.deepEqual(state.posts()[0].categories, ['Languages']);
  assert.equal(parseAggregate(store.get(KEY)!)!.lines.get('A')!.meta.version, CACHE_VERSION);
});

test('a version bump does not re-read a source that was told to wait', async () => {
  const { kv, store } = fakeKv();
  const one = [sources[0]];
  await runIngest(envWith(kv), one, async () => [item('A', 'p1', '2026-10-01T00:00:00Z')], T0);
  ageVersion(store, 'A', (meta) => {
    meta.retryAt = after(24 * 60 * MIN).toISOString();
  });
  let calls = 0;
  await runIngest(envWith(kv), one, async () => { calls += 1; return []; }, after(MIN));
  assert.equal(calls, 0);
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
  const none = find(state, 'NoFeed');
  assert.equal(none?.ok, false);
  assert.equal(none?.error, 'No feed URL configured');
});

test('merged posts are sorted newest first across sources', async () => {
  const { kv } = fakeKv();
  await runIngest(envWith(kv), sources, async () => [item('A', 'a-old', '2026-10-01T00:00:00Z')], T0);
  const state = await runIngest(envWith(kv), sources, async () => [item('B', 'b-new', '2026-10-25T00:00:00Z')], after(MIN));
  assert.deepEqual(state.posts().map((i) => i.title), ['b-new', 'a-old']);
});

test('posts a feed no longer lists stay in the archive, and a repeated post is not duplicated', async () => {
  const { kv } = fakeKv();
  const one = [sources[0]];
  await runIngest(envWith(kv), one, async (s) => [item(s.name, 'p1', '2026-10-01T00:00:00Z'), item(s.name, 'p2', '2026-10-02T00:00:00Z')], T0);
  const state = await runIngest(envWith(kv), one, async (s) => [item(s.name, 'p2', '2026-10-02T00:00:00Z'), item(s.name, 'p3', '2026-10-03T00:00:00Z')], after(CACHE_TTL_MS));
  assert.deepEqual(state.posts().map((i) => i.title), ['p3', 'p2', 'p1']);
});

test('the archive is capped per source, and the lists the page loads hold the newest few of each source', async () => {
  const many = (s: string, n: number) =>
    Array.from({ length: n }, (_, k) => item(s, `p${k}`, new Date(Date.UTC(2026, 0, 1) + k * 3600_000).toISOString()));
  const names = Array.from({ length: 12 }, (_, k) => `S${k}`);
  const list: Source[] = names.map((n) => ({ name: n, siteUrl: `https://${n}.example`, feedUrl: `https://${n}.example/feed` }));
  const { kv, store } = fakeKv();
  let state!: IngestResult;
  for (let k = 0; k < 12; k++) state = await runIngest(envWith(kv), list, async (s) => many(s.name, 150), after(k * MIN));
  assert.equal(state.sources[0].count, MAX_ITEMS_PER_SOURCE);
  assert.equal(state.posts().length, 12 * MAX_ITEMS_PER_SOURCE, 'every source keeps its newest posts');
  const full = JSON.parse(store.get(READS_KEY)!);
  const head = JSON.parse(store.get(HEAD_KEY)!);
  assert.equal(full.items.length, 12 * LIST_ITEMS);
  assert.equal(head.items.length, 12 * HEAD_PER_SOURCE);
  assert.equal(full.sources.length, 12);
  assert.equal(full.items.find((i: { source: string }) => i.source === 'S0').title, 'p149', 'the newest post comes first within a source');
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
  const b = find(state, 'B');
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
  assert.equal(find(state, 'A')?.ok, true);
  assert.equal(find(state, 'B')?.ok, true);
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

test('the stored state is text with one line per source, and the lists the page loads are joined from it', async () => {
  const { kv, store } = fakeKv();
  await runIngest(envWith(kv), sources, async (s) => [item(s.name, 'post', '2026-10-20T00:00:00Z')], T0);
  const text = store.get(KEY)!;
  assert.ok(text.startsWith('v2 '));
  assert.equal(text.split('\n').length, 1 + 1, 'a header and the one source read so far');
  assert.equal(JSON.parse(store.get(READS_KEY)!).items.length, 1);
  assert.equal(JSON.parse(store.get(HEAD_KEY)!).items.length, 1);
  assert.equal(JSON.parse(store.get(READS_KEY)!).sources.length, 4, 'every source is listed, read or not');
  // A run that reads nothing still reports the sources, built from the stored text.
  const idle = await runIngest(envWith(kv), [sources[0]], async () => [], after(MIN));
  assert.equal(idle.posts().length, 1);
  assert.equal(idle.sources[0].count, 1);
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
  assert.equal(find(state, 'B')?.error, CRASH_ERROR);
  assert.equal(find(state, 'C')?.error, CRASH_ERROR);
  assert.deepEqual(calls, ['A'], 'neither is read again at once');
});

test('a run that dies after skipping a source keeps that source in the note for the next run', async () => {
  const { kv } = fakeKv();
  const fetcher = async (s: Source) => [item(s.name, 'p', '2026-10-01T00:00:00Z')];
  await runIngest(envWith(kv), sources, fetcher, T0);
  await kv.put(ATTEMPT_KEY, JSON.stringify({ sources: ['B'], at: after(MIN).toISOString() }));
  // This run marks B in memory, writes the note, then dies while reading C.
  const dying = async () => {
    throw new Error('stand-in for running out of CPU time');
  };
  let note = '';
  const spy = {
    get: kv.get,
    put: async (k: string, v: string) => {
      if (k === ATTEMPT_KEY) {
        note = v;
        await kv.put(k, v);
      } else throw new Error('died');
    },
  };
  await runIngest(envWith(spy), sources, dying, after(2 * MIN)).catch(() => null);
  const kept = JSON.parse(note).sources;
  assert.ok('B' in kept && 'C' in kept, 'B stays in the note beside C');
});

test('state in the old JSON format is not read; the old lists are served until every source has been read again', async () => {
  const oldLists = JSON.stringify({ items: [{ source: 'A', title: 'old list', link: 'https://a.example/old', date: '2026-10-01T00:00:00.000Z', summary: 's' }], sources: [] });
  const { kv, store } = fakeKv({ [KEY]: JSON.stringify({ sources: { A: { items: [] } }, rss: '', reads: {} }), [READS_KEY]: oldLists, [HEAD_KEY]: oldLists });
  const fetcher = async (s: Source) => [item(s.name, 'fresh', '2026-10-20T00:00:00Z')];

  await runIngest(envWith(kv), sources, fetcher, T0);
  assert.ok(store.get(KEY)!.startsWith('v2 '), 'the state is converted at once');
  assert.equal(store.get(READS_KEY), oldLists, 'the old list stays while only A has been read again');
  await runIngest(envWith(kv), sources, fetcher, after(MIN));
  assert.equal(store.get(READS_KEY), oldLists, 'and while C is still waiting');
  await runIngest(envWith(kv), sources, fetcher, after(2 * MIN));
  const now = JSON.parse(store.get(READS_KEY)!);
  assert.deepEqual(now.items.map((i: { title: string }) => i.title).sort(), ['fresh', 'fresh', 'fresh'], 'replaced once every source with a feed has been read');
  assert.equal(JSON.parse(store.get(HEAD_KEY)!).items.length, 3);
});

test('a repeated failure with the same message does not rewrite the lists the page loads', async () => {
  const { kv, store, writes } = fakeKv();
  const one = [sources[0]];
  await runIngest(envWith(kv), one, async () => [item('A', 'p', '2026-10-01T00:00:00Z')], T0);
  const failing = async () => {
    throw new Error('HTTP 503');
  };
  await runIngest(envWith(kv), one, failing, after(CACHE_TTL_MS));
  const published = store.get(READS_KEY);
  const before = writes();
  await runIngest(envWith(kv), one, failing, after(CACHE_TTL_MS + RETRY_AFTER_MS + MIN));
  assert.equal(writes() - before, 2, 'only the attempt note and the state: the page shows the same thing');
  assert.equal(store.get(READS_KEY), published);
  assert.ok(JSON.parse(published!).sources[0].error, 'the first failure was published');
});

test('a feed that has not changed keeps its posts, hands its validators back, and rewrites nothing the page shows', async () => {
  const { kv, store, writes } = fakeKv();
  const one = [sources[0]];
  const seen: (Validators | undefined)[] = [];
  const fetcher = async (_s: Source, previous?: Validators) => {
    seen.push(previous);
    return previous?.etag ? { items: null, etag: previous.etag } : { items: [item('A', 'p', '2026-10-01T00:00:00Z')], etag: '"v1"' };
  };
  await runIngest(envWith(kv), one, fetcher, T0);
  const published = store.get(READS_KEY);
  const before = writes();
  const state = await runIngest(envWith(kv), one, fetcher, after(CACHE_TTL_MS));
  assert.deepEqual(seen, [undefined, { etag: '"v1"', lastModified: undefined }]);
  assert.equal(find(state, 'A')?.ok, true);
  assert.equal(find(state, 'A')?.count, 1);
  assert.deepEqual(state.posts().map((i) => i.title), ['p']);
  assert.equal(writes() - before, 2, 'the attempt note and the state only');
  assert.equal(store.get(READS_KEY), published);
  assert.equal(parseAggregate(store.get(KEY)!)!.lines.get('A')!.meta.etag, '"v1"');
});

test('after a failure the next read is a full one, not a conditional one', async () => {
  const { kv } = fakeKv();
  const one = [sources[0]];
  const seen: (Validators | undefined)[] = [];
  let n = 0;
  const fetcher = async (_s: Source, previous?: Validators) => {
    seen.push(previous);
    n += 1;
    if (n === 2) throw new Error('HTTP 500');
    return { items: [item('A', 'p', '2026-10-01T00:00:00Z')], etag: '"v1"' };
  };
  await runIngest(envWith(kv), one, fetcher, T0);
  await runIngest(envWith(kv), one, fetcher, after(CACHE_TTL_MS));
  await runIngest(envWith(kv), one, fetcher, after(CACHE_TTL_MS + RETRY_AFTER_MS + MIN));
  assert.equal(seen[1]?.etag, '"v1"');
  assert.equal(seen[2], undefined);
});

test('a 429 waits the cache time, and a longer Retry-After waits that long, up to a day', async () => {
  const { kv } = fakeKv();
  const one = [sources[0]];
  let calls = 0;
  let wait: number | undefined;
  const limited = async () => {
    calls += 1;
    throw new FeedError('HTTP 429', false, wait);
  };
  await runIngest(envWith(kv), one, limited, T0);
  await runIngest(envWith(kv), one, limited, after(CACHE_TTL_MS - MIN));
  assert.equal(calls, 1, 'not asked again inside the cache time');
  await runIngest(envWith(kv), one, limited, after(CACHE_TTL_MS));
  assert.equal(calls, 2);

  wait = 3 * 24 * 60 * 60 * 1000; // asks for three days; we wait one
  const t = after(2 * CACHE_TTL_MS);
  const state = await runIngest(envWith(kv), one, limited, t);
  assert.equal(calls, 3);
  assert.equal(find(state, 'A')?.error, 'HTTP 429');
  await runIngest(envWith(kv), one, limited, new Date(t.getTime() + 24 * 60 * 60 * 1000 - MIN));
  assert.equal(calls, 3, 'still waiting');
  await runIngest(envWith(kv), one, limited, new Date(t.getTime() + 24 * 60 * 60 * 1000 + MIN));
  assert.equal(calls, 4);
});

const DAY = 24 * 60 * MIN;
const everyDays = (n: number, gapDays: number) => Array.from({ length: n }, (_, i) => ({ date: new Date(T0.getTime() - i * gapDays * DAY).toISOString() }));

test('the wait before a source is read again is a quarter of its usual gap between posts, within limits', () => {
  assert.equal(refreshAfterMs(everyDays(8, 1), false), DAY / 4, 'daily poster: 6 hours');
  assert.equal(refreshAfterMs(everyDays(8, 30), false), MAX_TTL_MS, 'monthly poster: capped at a day');
  assert.equal(refreshAfterMs(everyDays(8, 1 / 24), false), MIN_TTL_MS, 'hourly poster: floored at 2 hours');
  assert.equal(refreshAfterMs(everyDays(4, 30), false), CACHE_TTL_MS, 'too few dates to judge: the default');
  assert.equal(refreshAfterMs([{ date: 'not a date' }, ...everyDays(3, 30)], false), CACHE_TTL_MS, 'bad dates are ignored');
});

test('posts dated the same moment count once, so a feed that lists a daily batch is not read as constant posting', () => {
  const batch = (daysAgo: number) => Array.from({ length: 30 }, () => ({ date: new Date(T0.getTime() - daysAgo * DAY).toISOString() }));
  assert.equal(refreshAfterMs(batch(0), false), CACHE_TTL_MS, 'one batch: too few different dates to judge');
  assert.equal(refreshAfterMs([0, 7, 14, 21, 28, 35].flatMap(batch), false), MAX_TTL_MS, 'weekly batches: a day');
});

test('a read that found new posts never waits longer than the default', () => {
  assert.equal(refreshAfterMs(everyDays(8, 30), true), CACHE_TTL_MS);
  assert.equal(refreshAfterMs(everyDays(8, 1 / 24), true), MIN_TTL_MS);
});

test('a quiet source is read again only after its own wait, and a 304 keeps that wait', async () => {
  const one = [sources[0]];
  const { kv } = fakeKv();
  const calls: string[] = [];
  const posts = Array.from({ length: 6 }, (_, i) => item('A', `p${i}`, new Date(T0.getTime() - (i + 1) * 30 * DAY).toISOString()));
  const fetcher = async (_s: Source, previous?: Validators): Promise<FeedItem[] | { items: null; etag: string }> => {
    calls.push(previous ? '304' : 'full');
    return calls.length === 3 ? { items: null, etag: 'x' } : posts;
  };
  const ttl = async () => parseAggregate(await kv.get(KEY, 'text'))!.lines.get('A')!.meta.ttlMs;
  await runIngest(envWith(kv), one, fetcher, T0);
  assert.equal(await ttl(), CACHE_TTL_MS, 'new posts on the first read: the default wait');
  await runIngest(envWith(kv), one, fetcher, after(CACHE_TTL_MS));
  assert.equal(await ttl(), MAX_TTL_MS, 'nothing new and a month between posts: a day');
  await runIngest(envWith(kv), one, fetcher, after(CACHE_TTL_MS + MAX_TTL_MS - MIN));
  assert.equal(calls.length, 2, 'not read before the day is over');
  await runIngest(envWith(kv), one, fetcher, after(CACHE_TTL_MS + MAX_TTL_MS));
  assert.equal(calls.length, 3);
  assert.equal(await ttl(), MAX_TTL_MS, 'a 304 leaves the stored wait alone');
});

test('state stored before the wait existed uses the default', async () => {
  const one = [sources[0]];
  const { kv } = fakeKv();
  let calls = 0;
  const fetcher = async () => (calls++, [item('A', 'p', '2026-10-01T00:00:00Z')]);
  await runIngest(envWith(kv), one, fetcher, T0);
  const agg = parseAggregate(await kv.get(KEY, 'text'))!;
  const line = agg.lines.get('A')!;
  delete line.meta.ttlMs;
  await kv.put(KEY, serializeAggregate(agg.header, [line]));
  await runIngest(envWith(kv), one, fetcher, after(CACHE_TTL_MS - MIN));
  assert.equal(calls, 1);
  await runIngest(envWith(kv), one, fetcher, after(CACHE_TTL_MS));
  assert.equal(calls, 2);
});

test('a source with maxStored keeps only that many of its newest posts', async () => {
  const { kv } = fakeKv();
  const short: Source[] = [{ name: 'R', siteUrl: 'https://r.example', feedUrl: 'https://r.example/feed', maxStored: 3 }];
  const fetcher = async () => Array.from({ length: 10 }, (_, n) => item('R', `post${n}`, `2026-10-${10 + n}T00:00:00Z`));
  const state = await runIngest(envWith(kv), short, fetcher, T0);
  assert.deepEqual(state.posts().map((p) => p.title), ['post9', 'post8', 'post7']);
});

test('a crash on the first source does not block bootstrap or legacy conversion', async () => {
  for (const legacy of [false, true]) {
    const { kv, store } = fakeKv();
    if (legacy) store.set(KEY, '{"sources":{}}');
    const interrupted = {
      get: kv.get,
      put: async (key: string, value: string) => {
        await kv.put(key, value);
        if (key === ATTEMPT_KEY) throw new Error('interrupted');
      },
    };
    await assert.rejects(runIngest(envWith(interrupted), sources, async () => [], T0), /interrupted/);
    const calls: string[] = [];
    const fetcher = async (s: Source) => { calls.push(s.name); return []; };
    const next = await runIngest(envWith(kv), sources, fetcher, after(5 * MIN));
    assert.equal(find(next, 'A')?.error, CRASH_ERROR);
    await runIngest(envWith(kv), sources, fetcher, after(10 * MIN));
    assert.deepEqual(calls, ['B', 'C']);
    assert.ok(store.has(READS_KEY));
  }
});

test('a stale attempt marker does not delay bootstrap', async () => {
  const { kv } = fakeKv({ [ATTEMPT_KEY]: JSON.stringify({ sources: { A: T0.toISOString() } }) });
  const state = await runIngest(envWith(kv), sources, async () => [], after(CACHE_TTL_MS));
  assert.equal(find(state, 'A')?.ok, true);
});

test('an overdue retry precedes a freshly expired cache despite its later last check', async () => {
  const { kv, writes } = fakeKv();
  const two = sources.slice(0, 2);
  await runIngest(envWith(kv), two, async () => [], T0);
  await runIngest(envWith(kv), two, async () => { throw new Error('HTTP 503'); }, after(MIN));
  const calls: string[] = [];
  const fetcher = async (s: Source) => { calls.push(s.name); return []; };
  const before = writes();
  await runIngest(envWith(kv), two, fetcher, after(CACHE_TTL_MS));
  assert.deepEqual(calls, ['B']);
  assert.equal(writes() - before, 4, 'no additional writes to track deadlines');
  await runIngest(envWith(kv), two, fetcher, after(CACHE_TTL_MS + MIN));
  assert.deepEqual(calls, ['B', 'A']);
});

test('fresh rules win and changed text invalidates AI answers even at the same link', async () => {
  const { kv } = fakeKv();
  const one = sources.slice(0, 1);
  const posts = ['a', 'b', 'c', 'd'].map((title) => ({ ...item('A', title, T0.toISOString()), by: 'weak' as const }));
  const ai = async (items: FeedItem[]) => ({ topics: new Map(items.map((i) => [i.link, ['Security']])), tokens: 10 });
  await runIngest(envWith(kv), one, async () => posts, T0, ai);
  const fresh = [
    { ...posts[0], by: 'rules' as const, categories: ['Languages'] },
    { ...posts[1], title: 'Edited' },
    { ...posts[2], summary: 'Edited' },
    posts[3],
  ];
  const next = await runIngest(envWith(kv), one, async () => fresh, after(CACHE_TTL_MS), async (items) => {
    assert.deepEqual(items.map((i) => i.link), [posts[1].link, posts[2].link]);
    return { topics: new Map([[posts[1].link, ['Data']]]), tokens: 5 };
  });
  const byLink = new Map(next.posts().map((p) => [p.link, p]));
  assert.equal(byLink.get(posts[0].link)?.by, 'rules');
  assert.deepEqual(byLink.get(posts[0].link)?.categories, ['Languages']);
  assert.deepEqual(byLink.get(posts[1].link)?.categories, ['Data']);
  assert.equal(byLink.get(posts[2].link)?.by, 'weak', 'an unanswered edit keeps the fresh rule result');
  assert.deepEqual(byLink.get(posts[3].link)?.categories, ['Security']);
});
