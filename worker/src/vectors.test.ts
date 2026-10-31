import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeVector } from '../../src/lib/stories.ts';
import { AI_BATCH, estimateTokens, postText, type AiEnv } from './ai-classify.ts';
import { VECTORS_DAILY_TOKEN_CAP } from './embed-plan.ts';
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
  // No vector, but the failure is written down so the next runs do not send the same posts again at once.
  const stored = parseVectors(store.get(VECTORS_KEY)!)!;
  assert.equal(stored.vectors.size, 0);
  assert.deepEqual(Object.keys(stored.failed ?? {}), ['https://s.example/1']);
});

// A model that takes everything except a text that says POISON.
const pickyAi = (calls: string[][]) =>
  ({
    run: async (_m: string, input: { text: string[] }) => {
      calls.push(input.text);
      if (input.text.some((t) => t.includes('POISON'))) throw new Error('the model rejected a text');
      return { data: input.text.map(() => [0.5, 0.25, 0.1, -0.3]) };
    },
  }) as unknown as Ai;
const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60 * 1000);

test('one post the model cannot take does not hold up the others or newer posts', async () => {
  const { kv, store } = fakeKv();
  const calls: string[][] = [];
  const env: AiEnv = { FEEDS: kv, AI: pickyAi(calls), AI_CLASSIFY: 'on' };
  const quiet = console.log;
  console.log = () => undefined;
  try {
    const list = [{ ...post(0, 1), title: 'POISON' }, post(1, 1.1), post(2, 1.2), post(3, 1.3)];
    await ensureVectors(env, list, NOW);
    assert.equal(parseVectors(store.get(VECTORS_KEY)!)!.vectors.size, 0, 'the whole batch failed');
    // Within the wait: nothing is sent for those posts, but a newer post is embedded at once.
    const callsBefore = calls.length;
    await ensureVectors(env, list, later(5));
    assert.equal(calls.length, callsBefore, 'the marked posts are left alone');
    await ensureVectors(env, [...list, post(9, 0.01)], later(6));
    assert.deepEqual([...parseVectors(store.get(VECTORS_KEY)!)!.vectors.keys()], ['https://s.example/9']);
    // After the wait, one post per run: the poisoned one fails alone, the good ones get their vector.
    for (let m = 20; m <= 60; m += 10) await ensureVectors(env, [...list, post(9, 0.01)], later(m));
    const done = parseVectors(store.get(VECTORS_KEY)!)!;
    assert.deepEqual([...done.vectors.keys()].sort(), ['https://s.example/1', 'https://s.example/2', 'https://s.example/3', 'https://s.example/9']);
    assert.deepEqual(Object.keys(done.failed ?? {}), ['https://s.example/0'], 'only the poisoned post is still marked');
    assert.ok(calls.some((texts) => texts.length === 1 && texts[0]!.startsWith('POISON')));
  } finally {
    console.log = quiet;
  }
});

test('embedding is counted per day in the stored header, and stops at the daily ceiling', async () => {
  const { kv, store, writes } = fakeKv();
  const calls: string[][] = [];
  const env: AiEnv = { FEEDS: kv, AI: aiOf(calls), AI_CLASSIFY: 'on' };
  const list = [post(1, 1), post(2, 1.1), post(3, 1.2)];
  // Yesterday's use does not count; today is within one post of the ceiling.
  const header = { model: '@cf/baai/bge-small-en-v1.5', usage: { day: '2026-10-31', tokens: VECTORS_DAILY_TOKEN_CAP - 4 } };
  store.set(VECTORS_KEY, JSON.stringify({ ...header, usage: { day: '2026-10-30', tokens: 999_999_999 } }));
  await ensureVectors(env, [list[0]!], NOW);
  assert.equal(calls.length, 1, 'yesterday does not count');
  const spent = parseVectors(store.get(VECTORS_KEY)!)!.usage!;
  assert.deepEqual(spent.day, '2026-10-31');
  assert.equal(spent.tokens, estimateTokens([postText(list[0]!)]));
  store.set(VECTORS_KEY, JSON.stringify(header));
  await ensureVectors(env, list, NOW);
  assert.equal(calls.length, 2);
  assert.equal(calls[1]!.length, 1, 'room for one post');
  const writesAfter = writes();
  await ensureVectors(env, list, NOW);
  await ensureVectors(env, list, later(10));
  assert.equal(calls.length, 2, 'at the ceiling nothing is sent');
  assert.equal(writes(), writesAfter, 'and nothing is written');
  // Tomorrow it starts again.
  await ensureVectors(env, list, new Date(NOW.getTime() + DAY));
  assert.equal(calls.length, 3);
});

test('a failed call is counted, and a model change forgets the failure marks but not the day\'s use', async () => {
  const { kv, store } = fakeKv();
  const quiet = console.log;
  console.log = () => undefined;
  try {
    await ensureVectors({ FEEDS: kv, AI: pickyAi([]), AI_CLASSIFY: 'on' }, [{ ...post(0, 1), title: 'POISON' }], NOW);
    const failed = parseVectors(store.get(VECTORS_KEY)!)!;
    assert.ok(failed.usage!.tokens > 0);
    assert.equal(Object.keys(failed.failed!).length, 1);
    await ensureVectors({ FEEDS: kv, AI: aiOf([]), AI_CLASSIFY: 'on', AI_MODEL: 'other-model' }, [], later(1));
    const changed = parseVectors(store.get(VECTORS_KEY)!)!;
    assert.equal(changed.model, 'other-model');
    assert.equal(changed.failed, undefined);
    assert.equal(changed.usage!.tokens, failed.usage!.tokens);
  } finally {
    console.log = quiet;
  }
});

test('a failure mark older than a day is forgotten', async () => {
  const { kv, store } = fakeKv();
  const quiet = console.log;
  console.log = () => undefined;
  try {
    await ensureVectors({ FEEDS: kv, AI: pickyAi([]), AI_CLASSIFY: 'on' }, [{ ...post(0, 1), title: 'POISON' }], NOW);
    assert.equal(Object.keys(parseVectors(store.get(VECTORS_KEY)!)!.failed!).length, 1);
    // The post is no longer listed by the source; two days on, the mark goes.
    await ensureVectors({ FEEDS: kv, AI: aiOf([]), AI_CLASSIFY: 'on' }, [], new Date(NOW.getTime() + 2 * DAY));
    assert.equal(parseVectors(store.get(VECTORS_KEY)!)!.failed, undefined);
  } finally {
    console.log = quiet;
  }
});

const vectorsReq = (query = '') => new Request(`https://site.example/api/vectors${query}`);
const noCtx = { waitUntil: () => undefined };

test('/api/vectors serves the stored vectors, and an empty answer before there are any', async () => {
  const { kv } = fakeKv();
  const empty = await (await serveVectors(vectorsReq(), { FEEDS: kv }, noCtx, undefined)).json();
  assert.deepEqual(empty, { model: null, vectors: {} });
  await ensureVectors({ FEEDS: kv, AI: aiOf([]), AI_CLASSIFY: 'on' }, [post(1, 1)], NOW);
  const full = (await (await serveVectors(vectorsReq(), { FEEDS: kv }, noCtx, undefined)).json()) as { model: string; vectors: Record<string, string> };
  assert.equal(full.model, '@cf/baai/bge-small-en-v1.5');
  assert.deepEqual(Object.keys(full.vectors), ['https://s.example/1']);
});

test('/api/vectors is kept at the edge under its path alone, so a query string does not reach KV again', async () => {
  const { kv } = fakeKv();
  await ensureVectors({ FEEDS: kv, AI: aiOf([]), AI_CLASSIFY: 'on' }, [post(1, 1)], NOW);
  const stored = new Map<string, Response>();
  const edge = { match: async (r: Request) => stored.get(r.url)?.clone(), put: async (r: Request, res: Response) => void stored.set(r.url, res) };
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) };
  const first = await serveVectors(vectorsReq(), { FEEDS: kv }, ctx, edge);
  await Promise.all(pending);
  assert.deepEqual([...stored.keys()], ['https://site.example/api/vectors']);
  const unreachable = { get: async () => { throw new Error('KV read'); } } as unknown as KVNamespace;
  for (const query of ['?x=1', '?x=2', '?x=1&y=2']) {
    const again = await serveVectors(vectorsReq(query), { FEEDS: unreachable }, ctx, edge);
    assert.equal(await again.text(), await first.clone().text());
  }
});
