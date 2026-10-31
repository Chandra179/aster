import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeVector } from '../../src/lib/stories.ts';
import { AI_BATCH, type AiEnv } from './ai-classify.ts';
import { KEY } from './ingest.ts';
import { ensureVectors, parseVectors, recentPosts, serveVectors, SOURCES_PER_RUN, VECTORS_KEY } from './vectors.ts';
import { serializeAggregate, writePosts, type StoredItem, type StoredLine } from './store.ts';

const NOW = new Date('2026-10-31T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;

function fakeKv() {
  const store = new Map<string, string>();
  let writes = 0;
  const kv = {
    get: async (k: string) => store.get(k) ?? null,
    put: async (k: string, v: string) => {
      writes++;
      store.set(k, v);
    },
  } as unknown as KVNamespace;
  return { kv, store, writes: () => writes };
}
const post = (i: number, daysAgo: number): StoredItem => ({
  source: 'S',
  title: `Post ${i}`,
  link: `https://s.example/${i}`,
  date: new Date(NOW.getTime() - daysAgo * DAY).toISOString(),
  summary: 'text',
});
const aiOf = (calls: string[][]) => ({ run: async (_m: string, input: { text: string[] }) => (calls.push(input.text), { data: input.text.map(() => [0.5, 0.25, 0.1, -0.3]) }) }) as unknown as Ai;

test('recent posts are embedded, newest first, a batch per run, and kept', async () => {
  const { kv, store } = fakeKv();
  const calls: string[][] = [];
  const env: AiEnv = { FEEDS: kv, AI: aiOf(calls), AI_CLASSIFY: 'on' };
  const posts = Array.from({ length: AI_BATCH + 5 }, (_, i) => post(i, 1 + i * 0.1));
  await ensureVectors(env, posts, NOW);
  assert.equal(calls[0]!.length, AI_BATCH);
  const first = parseVectors(store.get(VECTORS_KEY)!)!;
  assert.equal(first.vectors.size, AI_BATCH);
  assert.ok(first.vectors.has('https://s.example/0'), 'the newest post is first in line');
  await ensureVectors(env, posts, NOW);
  assert.equal(parseVectors(store.get(VECTORS_KEY)!)!.vectors.size, AI_BATCH + 5);
  assert.equal(decodeVector(first.vectors.get('https://s.example/0')!.vector).length, 4);
});

test('nothing is written when nothing changed, and old posts are dropped', async () => {
  const { kv, store, writes } = fakeKv();
  const env: AiEnv = { FEEDS: kv, AI: aiOf([]), AI_CLASSIFY: 'on' };
  await ensureVectors(env, [post(1, 1), post(2, 2)], NOW);
  await ensureVectors(env, [post(1, 1), post(2, 2)], NOW);
  assert.equal(writes(), 1);
  // A post older than the window is not embedded, and a stored vector is dropped once its post is that old, even though
  // the run no longer sees the post.
  await ensureVectors(env, [post(3, 20)], NOW);
  assert.equal(writes(), 1);
  await ensureVectors(env, [], new Date(NOW.getTime() + 7 * DAY));
  assert.deepEqual([...parseVectors(store.get(VECTORS_KEY)!)!.vectors.keys()], ['https://s.example/1']);
});

function aggregateOf(sourceCount: number) {
  const lines: StoredLine[] = Array.from({ length: sourceCount }, (_, i) => ({
    meta: { name: `Source ${i}`, ok: true, checkedAt: NOW.toISOString(), count: 1 },
    posts: writePosts([{ ...post(i, 1), source: `Source ${i}` }]),
  }));
  return serializeAggregate({}, lines);
}

test('each run reads some of the sources, and consecutive runs together cover all of them', async () => {
  const { kv, store } = fakeKv();
  store.set(KEY, aggregateOf(30));
  const seen = new Set<string>();
  for (let run = 0; run < 3; run++) {
    const posts = await recentPosts({ FEEDS: kv }, new Date(NOW.getTime() + run * 10 * 60 * 1000));
    assert.ok(posts.length <= SOURCES_PER_RUN);
    for (const p of posts) seen.add(p.source);
  }
  assert.equal(seen.size, 30);
});

test('with fewer sources than a run takes, every run reads them all; with no state it reads nothing', async () => {
  const { kv, store } = fakeKv();
  assert.deepEqual(await recentPosts({ FEEDS: kv }, NOW), []);
  store.set(KEY, aggregateOf(5));
  assert.equal((await recentPosts({ FEEDS: kv }, NOW)).length, 5);
});

test('it does nothing when the AI stage is off, and does not throw when the AI breaks', async () => {
  const { kv, store } = fakeKv();
  await ensureVectors({ FEEDS: kv, AI: aiOf([]), AI_CLASSIFY: 'off' }, [post(1, 1)], NOW);
  assert.equal(store.size, 0);
  const broken = { run: async () => ({ data: [] }) } as unknown as Ai;
  const quiet = console.log;
  console.log = () => undefined;
  try {
    await ensureVectors({ FEEDS: kv, AI: broken, AI_CLASSIFY: 'on' }, [post(1, 1)], NOW);
  } finally {
    console.log = quiet;
  }
  assert.equal(store.size, 0);
});

test('/api/vectors serves the stored vectors, and an empty answer before there are any', async () => {
  const { kv } = fakeKv();
  const empty = await (await serveVectors({ FEEDS: kv })).json();
  assert.deepEqual(empty, { model: null, vectors: {} });
  await ensureVectors({ FEEDS: kv, AI: aiOf([]), AI_CLASSIFY: 'on' }, [post(1, 1)], NOW);
  const full = (await (await serveVectors({ FEEDS: kv })).json()) as { model: string; vectors: Record<string, string> };
  assert.equal(full.model, '@cf/baai/bge-small-en-v1.5');
  assert.deepEqual(Object.keys(full.vectors), ['https://s.example/1']);
});
