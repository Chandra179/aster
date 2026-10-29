import { test } from 'node:test';
import assert from 'node:assert/strict';
import { serveReadsJson, READS_MAX_AGE, READS_STALE } from './reads.ts';
import { HEAD_ITEMS, HEAD_KEY, KEY, READS_KEY } from './ingest.ts';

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

const waits: Promise<unknown>[] = [];
const ctx = { waitUntil: (p: Promise<unknown>) => void waits.push(p) };
const req = (method = 'GET') => new Request('https://site.example/reads.json', { method });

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

test('without the ready-made body it is built from the stored state once, and saved for the next visitor', async () => {
  const { kv, store } = fakeKv({ [KEY]: JSON.stringify({ sources: {}, rss: '', reads }) });
  const res = await serveReadsJson(req(), { FEEDS: kv }, ctx, fakeEdge());
  await Promise.all(waits);
  assert.deepEqual(await res!.json(), reads);
  assert.deepEqual(JSON.parse(store.get(READS_KEY)!), reads);
});

test('with no state at all it returns null so the caller can ingest first', async () => {
  const { kv } = fakeKv();
  assert.equal(await serveReadsJson(req(), { FEEDS: kv }, ctx, fakeEdge()), null);
});

test('the head is only the newest posts, with every source, and is built and saved the same way', async () => {
  const many = {
    items: Array.from({ length: HEAD_ITEMS + 20 }, (_, n) => ({ ...reads.items[0], link: `https://a.example/${n}` })),
    sources: [{ source: 'A', ok: true, checkedAt: null, count: 1 }],
  };
  const { kv, store } = fakeKv({ [KEY]: JSON.stringify({ sources: {}, rss: '', reads: many }) });
  const res = await serveReadsJson(req(), { FEEDS: kv }, ctx, fakeEdge(), 'head');
  await Promise.all(waits);
  const head = (await res!.json()) as { items: unknown[]; sources: unknown };
  assert.equal(head.items.length, HEAD_ITEMS);
  assert.deepEqual(head.items[0], many.items[0]);
  assert.deepEqual(head.sources, many.sources);
  assert.equal(JSON.parse(store.get(HEAD_KEY)!).items.length, HEAD_ITEMS);
  assert.equal(store.has(READS_KEY), false, 'the full body is not written when only the head was asked for');
});

test('with a slim stored state the list is built from the per-source items and the sources list', async () => {
  const slim = { sources: { A: { ok: true, checkedAt: '2026-10-20T00:00:00.000Z', items: reads.items } } };
  const { kv, store } = fakeKv({ [KEY]: JSON.stringify(slim) });
  const list = [{ name: 'A', siteUrl: 'https://a.example', feedUrl: 'https://a.example/feed', logo: '/logos/a.svg' }, { name: 'B', siteUrl: 'https://b.example', feedUrl: 'https://b.example/feed' }];
  const res = await serveReadsJson(req(), { FEEDS: kv }, ctx, fakeEdge(), 'full', list);
  await Promise.all(waits);
  const body = (await res!.json()) as { items: unknown[]; sources: { source: string; error?: string }[] };
  assert.equal(body.items.length, 1);
  assert.deepEqual(body.sources.map((s) => [s.source, s.error]), [['A', undefined], ['B', 'Not fetched yet']]);
  assert.equal(JSON.parse(store.get(READS_KEY)!).items.length, 1);
});

test('only GET is cached at the edge', async () => {
  const { kv } = fakeKv({ [READS_KEY]: JSON.stringify(reads) });
  const edge = fakeEdge();
  await serveReadsJson(req('HEAD'), { FEEDS: kv }, ctx, edge);
  await Promise.all(waits);
  assert.equal(edge.map.size, 0);
});
