import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runIngest, renderRss, KEY, type Env, type StoredState } from './ingest.ts';
import type { FeedItem, Source } from '../../src/lib/feeds.ts';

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

test('each run fetches one source and advances the cursor, with one KV write', async () => {
  const { kv, writes } = fakeKv();
  const called: string[] = [];
  const fetcher = async (s: Source) => {
    called.push(s.name);
    return [item(s.name, 'post', '2026-10-20T00:00:00Z')];
  };

  const state = await runIngest(envWith(kv), sources, fetcher, new Date('2026-10-28T12:00:00Z'));

  assert.deepEqual(called, ['A']);
  assert.equal(state.cursor, 1);
  assert.equal(writes(), 1, 'exactly one KV write per run');
  assert.equal(state.reads.items.length, 1);
});

test('runs rotate through every source with a feed and wrap around', async () => {
  const { kv } = fakeKv();
  const calls: string[] = [];
  const fetcher = async (s: Source) => {
    calls.push(s.name);
    return [];
  };
  let state: StoredState | undefined;
  for (let run = 0; run < 4; run++) state = await runIngest(envWith(kv), sources, fetcher);

  assert.deepEqual(calls, ['A', 'B', 'C', 'A']);
  assert.equal(state?.cursor, 1);
});

test("a failed fetch keeps that source's last good items and records the error", async () => {
  const seeded = await runIngest(envWith(fakeKv().kv), sources, async (s) => [item(s.name, 'old', '2026-10-01T00:00:00Z')]);
  const { kv } = fakeKv(seeded);
  // The seeded run fetched A. The next run's cursor points at B, so make B fail.
  const state = await runIngest(envWith(kv), sources, async () => {
    throw new Error('HTTP 503');
  }, new Date('2026-10-28T12:15:00Z'));

  const b = state.reads.sources.find((s) => s.source === 'B');
  assert.equal(b?.ok, false);
  assert.equal(b?.error, 'HTTP 503');

  const a = state.reads.sources.find((s) => s.source === 'A');
  assert.equal(a?.ok, true, 'A was not fetched this run, so its last result stands');
  assert.equal(a?.count, 1);
  assert.ok(state.reads.items.some((i) => i.title === 'old'));
});

test('a failing source that keeps its items shows the error next to its old count', async () => {
  const seeded = await runIngest(envWith(fakeKv().kv), sources, async (s) => [item(s.name, 'old', '2026-10-01T00:00:00Z')]);
  // Cursor is at B. Run three times with A failing to reach A again.
  const { kv } = fakeKv({ ...seeded, cursor: 0 });
  const state = await runIngest(envWith(kv), sources, async () => {
    throw new Error('HTTP 503');
  });
  const a = state.reads.sources.find((s) => s.source === 'A');
  assert.equal(a?.ok, false);
  assert.equal(a?.error, 'HTTP 503');
  assert.equal(a?.count, 1, 'previous items are kept');
  assert.ok(state.reads.items.some((i) => i.title === 'old'));
});

test('sources without a feed URL are reported, not fetched', async () => {
  const { kv } = fakeKv();
  const state = await runIngest(envWith(kv), sources, async () => []);
  const none = state.reads.sources.find((s) => s.source === 'NoFeed');
  assert.equal(none?.ok, false);
  assert.equal(none?.error, 'No feed URL configured');
});

test('merged items are sorted newest first across sources', async () => {
  const seeded = await runIngest(envWith(fakeKv().kv), sources, async () => [item('A', 'a-old', '2026-10-01T00:00:00Z')]);
  const { kv } = fakeKv(seeded);
  const state = await runIngest(envWith(kv), sources, async () => [item('B', 'b-new', '2026-10-25T00:00:00Z')]);
  assert.deepEqual(state.reads.items.map((i) => i.title), ['b-new', 'a-old']);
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
  assert.ok(xml.includes('<link>https://site.example/reads</link>'));
});
