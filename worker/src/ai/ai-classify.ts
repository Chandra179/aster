import { TOPICS, topLevel, type CategoryBy } from '../../../src/lib/feeds/categories.ts';
import type { FeedItem } from '../../../src/lib/feeds/feeds.ts';
import { buildTopics, decide, type Prior, MAX_EXAMPLES_PER_SOURCE, MAX_EXAMPLES_PER_TOPIC, MIN_EXAMPLES, type Topics } from './ai-topics.ts';

export const DEFAULT_MODEL = '@cf/baai/bge-small-en-v1.5';
// v3: the topic list shrank (Product and Business is gone), so the old centres are not reused.
export const TOPICS_KEY = 'topics:v3';
// Posts embedded in one run (one batched AI call) and the text sent per post.
export const AI_BATCH = 20;
const TEXT_CHARS = 500;
const EMBED_CHUNK = 50;
// Rough size of a post in tokens: characters / 4. The daily cap is about 60% of the free allowance at
// 1,841 Neurons per million tokens (10,000 Neurons a day), leaving room for the estimate being off.
export const DAILY_TOKEN_CAP = 3_000_000;
const REBUILD_AFTER_MS = 14 * 24 * 60 * 60 * 1000;
const RETRY_FAILED_AFTER_MS = 60 * 60 * 1000;

export interface AiEnv {
  AI?: Ai;
  AI_CLASSIFY?: string;
  AI_MODEL?: string;
  FEEDS: KVNamespace;
}

export interface ExampleItem {
  source: string;
  title: string;
  summary: string;
  date: string;
  categories?: string[];
  by?: CategoryBy;
}

export const aiOn = (env: AiEnv) => !!env.AI && env.AI_CLASSIFY === 'on';
export const modelOf = (env: AiEnv) => env.AI_MODEL || DEFAULT_MODEL;
export const postText = (i: { title: string; summary: string }) => `${i.title}. ${i.summary}`.slice(0, TEXT_CHARS);
export const estimateTokens = (texts: string[]) => Math.ceil(texts.reduce((n, t) => n + t.length, 0) / 4);

// One call per chunk of texts; every vector must come back, or the whole thing counts as failed.
export async function embed(env: AiEnv, texts: string[]): Promise<number[][]> {
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += EMBED_CHUNK) {
    const chunk = texts.slice(i, i + EMBED_CHUNK);
    const ai = env.AI as unknown as { run(model: string, input: unknown): Promise<unknown> };
    const res = (await ai.run(modelOf(env), { text: chunk })) as { data?: number[][] };
    if (!res?.data || res.data.length !== chunk.length || res.data.some((v) => !Array.isArray(v) || !v.length)) {
      throw new Error('embedding response had the wrong shape');
    }
    out.push(...res.data);
  }
  return out;
}

// Picks the posts the rules were sure about and that have exactly one topic, a few per source so one blog
// cannot dominate a topic.
export function pickExamples(items: ExampleItem[]): Record<string, ExampleItem[]> {
  const byTopic: Record<string, ExampleItem[]> = {};
  for (const topic of TOPICS) {
    const pool = items
      .filter((i) => i.by === 'rules' && topLevel(i.categories).length === 1 && i.categories?.[0] === topic)
      .sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
    const perSource = new Map<string, number>();
    byTopic[topic] = pool
      .filter((i) => {
        const n = perSource.get(i.source) ?? 0;
        perSource.set(i.source, n + 1);
        return n < MAX_EXAMPLES_PER_SOURCE;
      })
      .slice(0, MAX_EXAMPLES_PER_TOPIC);
  }
  return byTopic;
}

export async function loadTopics(env: AiEnv): Promise<Topics | null> {
  return env.FEEDS.get<Topics>(TOPICS_KEY, 'json');
}

// Builds the topic centres when there are none (or they are old, or a failed attempt is an hour old). Cheap to call:
// it returns without any AI call while the examples are too few.
// `stored` may be a function so the posts are only gathered when the topics really have to be built.
export async function ensureTopics(env: AiEnv, stored: ExampleItem[] | (() => ExampleItem[]), now: Date = new Date()): Promise<Topics | null> {
  if (!aiOn(env)) return null;
  const current = await loadTopics(env);
  const age = current ? now.getTime() - Date.parse(current.builtAt) : Infinity;
  // A topic that had too few examples when the centres were built (a new topic, or posts not yet re-read) is picked up
  // by a rebuild at most once an hour, instead of waiting two weeks.
  const missingTopic = !!current?.ready && TOPICS.some((t) => !(t in current.examples)) && now.getTime() - Date.parse(current.triedAt ?? current.builtAt) >= RETRY_FAILED_AFTER_MS;
  if (current && current.model === modelOf(env) && !missingTopic && age < (current.ready ? REBUILD_AFTER_MS : RETRY_FAILED_AFTER_MS)) return current;

  const picked = pickExamples(typeof stored === 'function' ? stored() : stored);
  const topics = TOPICS.filter((t) => picked[t].length > 0);
  if (!topics.some((t) => picked[t].length >= MIN_EXAMPLES)) return current;
  // Nothing new to learn: the same topics are already there, so keep the old centres (and try again in an hour).
  if (missingTopic && !TOPICS.some((t) => !(t in current!.examples) && picked[t].length >= MIN_EXAMPLES)) {
    await env.FEEDS.put(TOPICS_KEY, JSON.stringify({ ...current, triedAt: now.toISOString() }));
    return current;
  }
  try {
    const texts = topics.flatMap((t) => picked[t].map(postText));
    const vectors = await embed(env, texts);
    const examples: Record<string, number[][]> = {};
    let at = 0;
    for (const t of topics) {
      examples[t] = vectors.slice(at, at + picked[t].length);
      at += picked[t].length;
    }
    const built = buildTopics(examples, modelOf(env), now);
    await env.FEEDS.put(TOPICS_KEY, JSON.stringify(built));
    console.log(`ai topics built: ready=${built.ready} agreement=${built.agreement.toFixed(2)} minSim=${built.minSim.toFixed(2)}`, built.examples);
    return built;
  } catch (err) {
    const failed: Topics = {
      model: modelOf(env), builtAt: now.toISOString(), ready: false, error: err instanceof Error ? err.message : String(err),
      centres: {}, examples: {}, agreement: 0, minSim: 1,
    };
    await env.FEEDS.put(TOPICS_KEY, JSON.stringify(failed));
    console.log(`ai topics failed: ${failed.error}`);
    return failed;
  }
}

export type AiClassifier = (items: FeedItem[], budgetTokens: number) => Promise<{ topics: Map<string, string[]>; tokens: number }>;

// Classifies up to AI_BATCH posts with one embedding call. Never throws: on any problem it returns nothing, and
// the caller keeps the rules' answer.
// `sourceTopics` maps a blog's name to its own topic, which counts as a prior.
export function makeClassifier(env: AiEnv, sourceTopics: Map<string, string> = new Map()): AiClassifier {
  return async (items, budgetTokens) => {
    const none = { topics: new Map<string, string[]>(), tokens: 0 };
    if (!aiOn(env) || !items.length) return none;
    try {
      const topics = await loadTopics(env);
      if (!topics?.ready || topics.model !== modelOf(env)) return none;
      const batch = items.slice(0, AI_BATCH);
      const texts = batch.map(postText);
      const tokens = estimateTokens(texts);
      if (tokens > budgetTokens) return none;
      const vectors = await embed(env, texts);
      const out = new Map<string, string[]>();
      batch.forEach((item, i) => {
        const prior: Prior = { rules: item.by === 'weak' ? topLevel(item.categories) : undefined, source: sourceTopics.get(item.source) };
        const picked = decide(vectors[i], topics, prior);
        if (picked) out.set(item.link, picked);
      });
      return { topics: out, tokens };
    } catch (err) {
      console.log(`ai classify failed: ${err instanceof Error ? err.message : String(err)}`);
      return none;
    }
  };
}

// Read-only summary for /api/ai-status: whether the stage can run and how good its examples were. No post data.
export async function aiStatus(env: AiEnv) {
  const topics = await loadTopics(env);
  return {
    binding: !!env.AI,
    flag: env.AI_CLASSIFY === 'on',
    model: modelOf(env),
    ready: !!topics?.ready && topics.model === modelOf(env),
    builtAt: topics?.builtAt ?? null,
    examples: topics?.examples ?? {},
    agreement: topics ? Number(topics.agreement.toFixed(3)) : null,
    minSim: topics ? Number(topics.minSim.toFixed(3)) : null,
    // The cause is in Workers Logs ("ai topics failed"); the raw text is not published.
    error: topics?.error ? 'The last build failed. See Workers Logs.' : null,
  };
}
