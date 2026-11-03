import { test } from 'node:test';
import assert from 'node:assert/strict';
import { serveFilteredRss, serveReadsJson, serveRss, readsFromAggregate, READS_MAX_AGE, READS_STALE } from './reads.ts';
import { HEAD_KEY, KEY, READS_KEY } from './ingest.ts';
import { serializeAggregate, writePosts, type StoredItem } from './store.ts';
import type { Source } from '../../src/lib/feeds.ts';

const reads = { items: [{ source: 'A', title: 't', link: 'https://a.example/1', date: '2026-10-20T00:00:00.000Z', summary: 's' }], sources: [] };

function fakeKv(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial));
  const calls = { get: 0, put: [] as string[] };
  const kv = {
    get: async (key: string, type?: string) => {
      calls.get += 1;
      const v = store.get(key);
      if (v === undefined) return null;
      if (type === 'json') return JSON.parse(v);
      if (type === 'stream') return new Response(v).body;
      return v;
    },
    put: async (key: string, value: string) => void (calls.put.push(key), store.set(key, value)),
  };
  return { kv: kv as unknown as KVNamespace, store, calls };
}

function fakeEdge() {
  const map = new Map<string, Response>();
  return {
    map,
    match: async (r: Request) => map.get(r.url)?.clone(),
    put: async (r: Request, res: Response) => void map.set(r.url, res),
  };
}
const cachedPaths = (edge: ReturnType<typeof fakeEdge>) => [...edge.map.keys()].map((key) => new URL(key).pathname).sort();

const waits: Promise<unknown>[] = [];
const ctx = { waitUntil: (p: Promise<unknown>) => void waits.push(p) };
const req = (method = 'GET') => new Request('https://site.example/reads.json', { method });

const list: Source[] = [
  { name: 'A', siteUrl: 'https://a.example', feedUrl: 'https://a.example/feed', logo: '/logos/a.svg' },
  { name: 'B', siteUrl: 'https://b.example', feedUrl: 'https://b.example/feed' },
];
const post = (n: number): StoredItem => ({ source: 'A', title: `t${n}`, link: `https://a.example/${n}`, date: new Date(Date.UTC(2026, 9, 1) + n * 3600_000).toISOString(), summary: 's' });
const aggregateWithA = () =>
  serializeAggregate({}, [{ meta: { name: 'A', feedUrl: 'https://a.example/feed', version: 5, ok: true, checkedAt: '2026-10-20T00:00:00.000Z', count: 40 }, posts: writePosts(Array.from({ length: 40 }, (_, n) => post(40 - n))) }]);

test('the ready-made body is sent as it is, with the cache header, and kept at the edge', async () => {
  const { kv, calls } = fakeKv({ [READS_KEY]: JSON.stringify(reads) });
  const edge = fakeEdge();
  const res = await serveReadsJson(req(), { FEEDS: kv }, ctx, edge);
  await Promise.all(waits);
  assert.deepEqual(await res!.json(), reads);
  assert.equal(res!.headers.get('cache-control'), `public, max-age=${READS_MAX_AGE}, stale-while-revalidate=${READS_STALE}`);
  assert.deepEqual(calls.put, [], 'nothing is written when the ready-made body exists');
  assert.equal(edge.map.size, 1);
});

test('an edge copy is answered without touching KV', async () => {
  const { kv, calls } = fakeKv({ [READS_KEY]: JSON.stringify(reads) });
  const edge = fakeEdge();
  await serveReadsJson(req(), { FEEDS: kv }, ctx, edge);
  await Promise.all(waits);
  const before = calls.get;
  const again = await serveReadsJson(req(), { FEEDS: kv }, ctx, edge);
  assert.deepEqual(await again!.json(), reads);
  assert.equal(calls.get, before);
});

test('a changed source list bypasses the edge copy from the previous deployment', async () => {
  const { kv, store } = fakeKv({ [READS_KEY]: JSON.stringify({ ...reads, sources: [{ source: 'A' }, { source: 'B' }] }) });
  const edge = fakeEdge();
  await serveReadsJson(req(), { FEEDS: kv }, ctx, edge, 'full', list);
  await Promise.all(waits);
  const current = { ...reads, sources: [{ source: 'A' }] };
  store.set(READS_KEY, JSON.stringify(current));
  const res = await serveReadsJson(req(), { FEEDS: kv }, ctx, edge, 'full', [list[0]]);
  assert.deepEqual(await res!.json(), current);
});

test('without the ready-made body it is joined from the stored text once, and saved for the next visitor', async () => {
  const { kv, store } = fakeKv({ [KEY]: aggregateWithA() });
  const res = await serveReadsJson(req(), { FEEDS: kv }, ctx, fakeEdge(), 'full', list);
  await Promise.all(waits);
  const body = (await res!.json()) as { items: { title: string }[]; sources: { source: string; error?: string; count: number; logo?: string }[] };
  assert.equal(body.items.length, 30, 'the newest 30 of that source');
  assert.equal(body.items[0].title, 't40', 'newest first within a source');
  assert.deepEqual(body.sources.map((s) => [s.source, s.error, s.count, s.logo]), [['A', undefined, 40, '/logos/a.svg'], ['B', 'Not fetched yet', 0, undefined]]);
  assert.equal(JSON.parse(store.get(READS_KEY)!).items.length, 30);
  assert.equal(store.has(HEAD_KEY), false, 'the head is not written when only the full list was asked for');
});

test('the head holds the newest few posts of each source and is built and saved the same way', async () => {
  const { kv, store } = fakeKv({ [KEY]: aggregateWithA() });
  const res = await serveReadsJson(req(), { FEEDS: kv }, ctx, fakeEdge(), 'head', list);
  await Promise.all(waits);
  const head = (await res!.json()) as { items: { title: string }[]; sources: unknown[] };
  assert.deepEqual(head.items.map((i) => i.title), ['t40', 't39', 't38']);
  assert.equal(head.sources.length, 2);
  assert.equal(JSON.parse(store.get(HEAD_KEY)!).items.length, 3);
  assert.equal(store.has(READS_KEY), false);
});

test('with no state at all, or state in the old format, it returns null so the caller can ingest first', async () => {
  assert.equal(await serveReadsJson(req(), { FEEDS: fakeKv().kv }, ctx, fakeEdge()), null);
  const old = fakeKv({ [KEY]: JSON.stringify({ sources: {}, rss: '', reads }) });
  assert.equal(await serveReadsJson(req(), { FEEDS: old.kv }, ctx, fakeEdge()), null);
  assert.equal(await readsFromAggregate({ FEEDS: old.kv }, list), null);
});

test('HEAD is answered from the edge copy but never stores one, and other methods skip the edge', async () => {
  const { kv, calls } = fakeKv({ [READS_KEY]: JSON.stringify(reads) });
  const edge = fakeEdge();
  await serveReadsJson(req('HEAD'), { FEEDS: kv }, ctx, edge);
  await serveReadsJson(req('POST'), { FEEDS: kv }, ctx, edge);
  await Promise.all(waits);
  assert.equal(edge.map.size, 0);
  await serveReadsJson(req(), { FEEDS: kv }, ctx, edge);
  await Promise.all(waits);
  assert.equal(edge.map.size, 1);
  const before = calls.get;
  assert.ok(await serveReadsJson(req('HEAD'), { FEEDS: kv }, ctx, edge));
  assert.equal(calls.get, before, 'a HEAD found the copy a GET made');
  await serveReadsJson(req('POST'), { FEEDS: kv }, ctx, edge);
  assert.equal(calls.get, before + 1, 'a POST is not answered from it');
});

test('caller query strings neither bypass the edge copy nor make another one', async () => {
  const { kv, calls } = fakeKv({ [READS_KEY]: JSON.stringify(reads), [HEAD_KEY]: JSON.stringify(reads) });
  const edge = fakeEdge();
  await serveReadsJson(req(), { FEEDS: kv }, ctx, edge);
  await Promise.all(waits);
  const before = calls.get;
  for (const query of ['?x=1', '?x=2', '?cache=bust&y=3', '?revision=other', '?']) {
    const res = await serveReadsJson(new Request(`https://site.example/reads.json${query}`), { FEEDS: kv }, ctx, edge);
    assert.deepEqual(await res!.json(), reads);
  }
  await Promise.all(waits);
  assert.equal(calls.get, before, 'none of them read KV');
  assert.deepEqual(cachedPaths(edge), ['/reads.json']);
  // The head copy is a different path, so it is not served the full list.
  await serveReadsJson(new Request('https://site.example/reads-head.json?x=1'), { FEEDS: kv }, ctx, edge, 'head');
  await Promise.all(waits);
  assert.deepEqual(cachedPaths(edge), ['/reads-head.json', '/reads.json']);
});

const rssReq = (query = '', method = 'GET') => new Request(`https://site.example/reads.xml${query}`, { method });
const rssEnv = (kv: KVNamespace) => ({ FEEDS: kv, SITE_URL: 'https://site.example' }) as never;
const NOW_DATE = new Date('2026-10-31T12:00:00Z');

test('/reads.xml is rendered from the head copy and kept at the edge under its path alone', async () => {
  const { kv, calls } = fakeKv({ [HEAD_KEY]: JSON.stringify(reads) });
  const edge = fakeEdge();
  const first = await serveRss(rssReq(), rssEnv(kv), ctx, list, edge, async () => null, NOW_DATE);
  await Promise.all(waits);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('content-type'), 'application/rss+xml; charset=utf-8');
  assert.match(await first.text(), /<title>A: t<\/title>/);
  assert.deepEqual(cachedPaths(edge), ['/reads.xml']);
  const before = calls.get;
  for (const query of ['', '?x=1', '?x=2&y=3']) assert.equal((await serveRss(rssReq(query), rssEnv(kv), ctx, list, edge, async () => null, NOW_DATE)).status, 200);
  assert.equal(calls.get, before, 'none of them read KV');
});

test('/reads.xml before anything is stored ingests once and is a 503 that is not stored when that gives nothing', async () => {
  const { kv, store } = fakeKv();
  const edge = fakeEdge();
  let ingested = 0;
  const none = await serveRss(rssReq(), rssEnv(kv), ctx, list, edge, async () => (ingested++, null), NOW_DATE);
  await Promise.all(waits);
  assert.equal(none.status, 503);
  assert.equal(none.headers.get('retry-after'), '300');
  assert.equal(ingested, 1);
  assert.equal(edge.map.size, 0, 'a 503 is never kept');
  // The ingest wrote the head copy: the next request serves it.
  const ok = await serveRss(rssReq(), rssEnv(kv), ctx, list, edge, async () => (store.set(HEAD_KEY, JSON.stringify(reads)), true), NOW_DATE);
  assert.equal(ok.status, 200);
});

test('a topic feed and a blog feed hold only their own posts, newest first, and unknown ones are a 404 that reads nothing', async () => {
  const feed = { items: [
    { source: 'A', title: 'old sec', link: 'https://a/1', date: '2026-10-01T00:00:00Z', summary: '', categories: ['Security'] },
    { source: 'B', title: 'new sec', link: 'https://b/1', date: '2026-10-02T00:00:00Z', summary: '', categories: ['Security', 'AI and ML: Agents'] },
    { source: 'B', title: 'ai only', link: 'https://b/2', date: '2026-10-03T00:00:00Z', summary: '', categories: ['AI and ML'] },
    { source: 'A', title: 'no topic', link: 'https://a/2', date: '2026-10-04T00:00:00Z', summary: '', categories: [] },
  ], sources: [] };
  const sources = [{ name: 'A', feedUrl: 'x' }, { name: 'B', feedUrl: 'y' }] as never;
  const { kv, calls } = fakeKv({ [READS_KEY]: JSON.stringify(feed) });
  const edge = fakeEdge();
  const get = (path: string) => serveFilteredRss(new Request(`https://site.example${path}`), rssEnv(kv), ctx, sources, edge, NOW_DATE);
  const titles = async (res: Response) => [...(await res.text()).matchAll(/<item>[\s\S]*?<title>([^<]*)<\/title>/g)].map((m) => m[1].replace(/^.*: /, ''));
  assert.deepEqual(await titles(await get('/reads/topic/security.xml')), ['new sec', 'old sec']);
  assert.deepEqual(await titles(await get('/reads/topic/ai-and-ml.xml')), ['ai only']);
  assert.deepEqual(await titles(await get('/reads/topic/other.xml')), ['no topic']);
  assert.deepEqual(await titles(await get('/reads/blog/b.xml')), ['ai only', 'new sec']);
  await Promise.all(waits);
  const before = calls.get;
  for (const path of ['/reads/topic/nope.xml', '/reads/blog/nope.xml', '/reads/topic/.xml']) {
    const res = await get(path);
    assert.equal(res.status, 404);
  }
  assert.equal(calls.get, before);
  assert.deepEqual(cachedPaths(edge), ['/reads/blog/b.xml', '/reads/topic/ai-and-ml.xml', '/reads/topic/other.xml', '/reads/topic/security.xml']);
});
