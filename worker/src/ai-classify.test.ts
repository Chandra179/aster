import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTopics, decide, MARGIN, MIN_EXAMPLES } from './ai-topics.ts';
import { ensureTopics, makeClassifier, pickExamples, TOPICS_KEY, AI_BATCH, type AiEnv, type ExampleItem } from './ai-classify.ts';
import { runIngest, KEY, type Env } from './ingest.ts';
import type { FeedItem, Source } from '../../src/lib/feeds.ts';

// Two made-up topics on different axes of a 3-number "embedding".
const vec = (x: number, y: number) => [x, y, 0.1];
const near = (axis: 'x' | 'y', i: number) => (axis === 'x' ? vec(1, 0.05 * (i % 3)) : vec(0.05 * (i % 3), 1));
const examples = (n = 10) => ({
  Infrastructure: Array.from({ length: n }, (_, i) => near('x', i)),
  Data: Array.from({ length: n }, (_, i) => near('y', i)),
});
const NOW = new Date('2026-10-28T12:00:00Z');

test('buildTopics makes centres, measures agreement, and decide picks the nearest topic', () => {
  const t = buildTopics(examples(), 'm', NOW);
  assert.equal(t.ready, true);
  assert.equal(t.agreement, 1);
  assert.deepEqual(decide(vec(1, 0), t), ['Infrastructure']);
  assert.deepEqual(decide(vec(0, 1), t), ['Data']);
  assert.equal(decide([-1, -1, -1], t), null, 'too far from every centre');
  assert.equal(decide(vec(1, 1), t), null, 'halfway between two tight topics is not close enough to either');
});

test('decide adds the runner-up only when it is nearly as close', () => {
  const topics = { centres: { A: [1, 0, 0], B: [0.96, 0.28, 0], C: [0, 1, 0] }, minSim: 0.5 } as never;
  assert.deepEqual(decide([0.98, 0.14, 0], topics), ['A', 'B']);
  assert.deepEqual(decide([1, 0, 0], topics), ['A'], 'B is further than the margin away');
  assert.ok(MARGIN > 0);
});

test('buildTopics stays off with too few examples or topics that overlap', () => {
  assert.equal(buildTopics({ A: [vec(1, 0)] }, 'm', NOW).ready, false);
  const spread = Array.from({ length: MIN_EXAMPLES + 2 }, (_, i) => vec(1, 0.1 * (i % 5)));
  const same = { A: spread, B: [...spread] };
  assert.equal(buildTopics(same, 'm', NOW).ready, false, 'indistinguishable topics are not trusted');
});

const stored = (n: number): ExampleItem[] =>
  ['Infrastructure', 'Data'].flatMap((topic) =>
    Array.from({ length: n }, (_, i) => ({ source: `${topic}${i % 4}`, title: `${topic} post ${i}`, summary: topic, date: `2026-10-${10 + (i % 10)}T00:00:00Z`, categories: [topic], by: 'rules' as const })),
  );

// A fake AI: text that mentions "Infrastructure" points along x, "Data" along y, anything else straight off to a far corner.
function fakeAi() {
  const calls: string[][] = [];
  const ai = {
    run: async (_model: string, input: { text: string[] }) => {
      calls.push(input.text);
      return { data: input.text.map((t) => (t.includes('Infrastructure') ? vec(1, 0) : t.includes('Data') ? vec(0, 1) : [-1, -1, -1])) };
    },
  };
  return { ai: ai as unknown as Ai, calls };
}

function fakeKv() {
  const store = new Map<string, string>();
  return {
    store,
    kv: {
      get: async (k: string, type?: string) => (store.has(k) ? (type === 'text' ? store.get(k)! : JSON.parse(store.get(k)!)) : null),
      put: async (k: string, v: string) => void store.set(k, v),
    } as unknown as KVNamespace,
  };
}

test('pickExamples uses only clear single-topic posts and caps each source', () => {
  const items = [...stored(20), { ...stored(1)[0], title: 'weak', by: 'weak' as const }, { ...stored(1)[0], title: 'two', categories: ['Data', 'Infrastructure'] }];
  const picked = pickExamples(items);
  assert.ok(picked.Infrastructure.every((i) => i.by === 'rules' && i.categories?.length === 1));
  const perSource = new Map<string, number>();
  for (const i of picked.Infrastructure) perSource.set(i.source, (perSource.get(i.source) ?? 0) + 1);
  assert.ok([...perSource.values()].every((n) => n <= 8));
});

test('ensureTopics does nothing when off or without enough examples, and builds once when ready', async () => {
  const { ai, calls } = fakeAi();
  const { kv, store } = fakeKv();
  const env: AiEnv = { FEEDS: kv, AI: ai, AI_CLASSIFY: 'off' };
  assert.equal(await ensureTopics(env, stored(20), NOW), null);
  env.AI_CLASSIFY = 'on';
  await ensureTopics(env, stored(2), NOW);
  assert.equal(calls.length, 0, 'no AI call while the examples are too few');
  const topics = await ensureTopics(env, stored(20), NOW);
  assert.equal(topics?.ready, true);
  assert.ok(store.has(TOPICS_KEY));
  const before = calls.length;
  await ensureTopics(env, stored(20), new Date(NOW.getTime() + 60_000));
  assert.equal(calls.length, before, 'built topics are reused');
});

test('a failing AI is recorded and not retried for an hour', async () => {
  const { kv } = fakeKv();
  let n = 0;
  const ai = { run: async () => { n += 1; throw new Error('quota'); } } as unknown as Ai;
  const env: AiEnv = { FEEDS: kv, AI: ai, AI_CLASSIFY: 'on' };
  const t = await ensureTopics(env, stored(20), NOW);
  assert.equal(t?.ready, false);
  await ensureTopics(env, stored(20), new Date(NOW.getTime() + 10 * 60_000));
  assert.equal(n, 1);
});

const feedItem = (source: string, title: string, by: FeedItem['by'], categories?: string[]): FeedItem => ({
  source, title, link: `https://x.example/${title}`, date: new Date('2026-10-20T00:00:00Z'), summary: '', by, ...(categories && { categories }),
});

test('the classifier labels uncertain posts, leaves unknown ones, and respects the budget and batch size', async () => {
  const { ai, calls } = fakeAi();
  const { kv } = fakeKv();
  const env: AiEnv = { FEEDS: kv, AI: ai, AI_CLASSIFY: 'on' };
  await ensureTopics(env, stored(20), NOW);
  const classify = makeClassifier(env);
  const out = await classify([feedItem('S', 'Infrastructure thing', 'weak'), feedItem('S', 'Data thing', 'label'), feedItem('S', 'Mystery', 'label')], 1_000_000);
  assert.deepEqual(out.topics.get('https://x.example/Infrastructure thing'), ['Infrastructure']);
  assert.deepEqual(out.topics.get('https://x.example/Data thing'), ['Data']);
  assert.equal(out.topics.has('https://x.example/Mystery'), false);
  assert.ok(out.tokens > 0);
  const seen = calls.length;
  assert.equal((await classify([feedItem('S', 'Infrastructure again', 'weak')], 1)).topics.size, 0, 'over budget: no call');
  assert.equal(calls.length, seen);
  const many = Array.from({ length: AI_BATCH + 5 }, (_, i) => feedItem('S', `Data ${i}`, 'label'));
  assert.equal((await classify(many, 1_000_000)).topics.size, AI_BATCH);
});

test('the classifier returns nothing instead of throwing when the AI breaks', async () => {
  const { kv } = fakeKv();
  const { ai } = fakeAi();
  await ensureTopics({ FEEDS: kv, AI: ai, AI_CLASSIFY: 'on' }, stored(20), NOW);
  const broken = { run: async () => ({ data: [] }) } as unknown as Ai;
  const out = await makeClassifier({ FEEDS: kv, AI: broken, AI_CLASSIFY: 'on' })([feedItem('S', 'Data one', 'label')], 1_000_000);
  assert.equal(out.topics.size, 0);
});

const sources: Source[] = [{ name: 'A', siteUrl: 'https://a.example', feedUrl: 'https://a.example/feed' }];

test('runIngest stores the AI answer, keeps it on later fetches, and works without an AI stage', async () => {
  const { kv, store } = fakeKv();
  const env = { FEEDS: kv, ASSETS: {} as Fetcher, SITE_URL: 'https://site.example' } as Env;
  let asked = 0;
  const ai = async (items: FeedItem[]) => {
    asked += items.length;
    return { topics: new Map(items.map((i) => [i.link, ['Data']])), tokens: 100 };
  };
  const fetcher = async () => [feedItem('A', 'Uncertain', 'label', ['Infrastructure']), feedItem('A', 'Clear', 'rules', ['Languages'])];
  const first = await runIngest(env, sources, fetcher, NOW, ai);
  const byTitle = (s: typeof first) => Object.fromEntries(s.posts().map((i) => [i.title, i]));
  assert.deepEqual(byTitle(first).Uncertain.categories, ['Data']);
  assert.equal(byTitle(first).Uncertain.by, 'ai');
  assert.equal(byTitle(first).Clear.by, 'rules');
  assert.equal(asked, 1, 'only the uncertain post is sent');
  assert.deepEqual(first.aiUsage, { day: '2026-10-28', tokens: 100 });

  // Fetched again after the cache expires: the AI's earlier answer is kept and nothing is sent again.
  const later = await runIngest(env, sources, fetcher, new Date(NOW.getTime() + 7 * 3_600_000), ai);
  assert.equal(asked, 1);
  assert.deepEqual(byTitle(later).Uncertain.categories, ['Data']);

  store.delete(KEY);
  const plain = await runIngest(env, sources, fetcher, NOW);
  assert.deepEqual(byTitle(plain).Uncertain.categories, ['Infrastructure'], 'no AI stage: the rules answer stays');
  assert.equal(plain.aiUsage, undefined);
});
