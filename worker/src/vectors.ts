import { encodeVector } from '../../src/lib/stories.ts';
import { DAY } from '../../src/lib/trending.ts';
import { AI_BATCH, aiOn, embed, modelOf, postText, type AiEnv } from './ai-classify.ts';
import { KEY } from './ingest.ts';
import { parseAggregate, type StoredItem } from './store.ts';

// One embedding per recent post, kept so the page can group posts by meaning (src/lib/stories.ts). The grouping itself
// runs in the browser: comparing every post with every other is too much CPU for a scheduled run on the free plan.
//
// Stored as text: a header line `{"model":...}`, then one `link<TAB>base64` line per post.
export const VECTORS_KEY = 'vec:v1';
// The page looks at 7 days; one more day keeps the edge of that window covered between cron runs.
const KEEP_MS = 8 * DAY;

// Its own cron, so it gets its own CPU budget (see wrangler.jsonc): every ten minutes, between the other two.
export const VECTORS_CRON = '1-59/10 * * * *';

export interface VectorStore {
  model: string;
  vectors: Map<string, string>;
}

export function parseVectors(text: string | null): VectorStore | null {
  if (!text) return null;
  const rows = text.split('\n');
  try {
    const { model } = JSON.parse(rows[0]!) as { model: string };
    const vectors = new Map<string, string>();
    for (const row of rows.slice(1)) {
      const cut = row.indexOf('\t');
      if (cut > 0) vectors.set(row.slice(0, cut), row.slice(cut + 1));
    }
    return { model, vectors };
  } catch {
    return null;
  }
}

export const serializeVectors = (store: VectorStore) =>
  [JSON.stringify({ model: store.model }), ...[...store.vectors].map(([link, v]) => `${link}\t${v}`)].join('\n');

// Embeds up to AI_BATCH recent posts that have no vector yet (newest first, so a fresh install fills in about ten runs)
// and forgets the vectors of posts that left the window. Never throws.
export async function ensureVectors(env: AiEnv, posts: StoredItem[], now = new Date()): Promise<void> {
  if (!aiOn(env)) return;
  try {
    const model = modelOf(env);
    const current = parseVectors(await env.FEEDS.get(VECTORS_KEY, 'text'));
    const known = current?.model === model ? current.vectors : new Map<string, string>();
    const recent = posts
      .filter((p) => /^https?:\/\//.test(p.link) && now.getTime() - Date.parse(p.date) < KEEP_MS && Date.parse(p.date) - now.getTime() < DAY)
      .sort((a, b) => (a.date < b.date ? 1 : -1));
    const wanted = new Set(recent.map((p) => p.link));
    const kept = new Map([...known].filter(([link]) => wanted.has(link)));
    const missing = recent.filter((p) => !kept.has(p.link)).slice(0, AI_BATCH);
    if (!missing.length && kept.size === known.size && current?.model === model) return;
    if (missing.length) {
      const made = await embed(env, missing.map(postText));
      missing.forEach((p, i) => kept.set(p.link, encodeVector(made[i]!)));
    }
    await env.FEEDS.put(VECTORS_KEY, serializeVectors({ model, vectors: kept }));
  } catch (err) {
    console.log(`vectors failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// GET /api/vectors: { model, vectors: { link: base64 } }. Empty until the first run has embedded something.
export async function serveVectors(env: { FEEDS: KVNamespace }): Promise<Response> {
  const stored = parseVectors(await env.FEEDS.get(VECTORS_KEY, 'text'));
  const body = `{"model":${JSON.stringify(stored?.model ?? null)},"vectors":{${[...(stored?.vectors ?? [])].map(([l, v]) => `${JSON.stringify(l)}:"${v}"`).join(',')}}}`;
  return new Response(body, {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': stored ? 'public, max-age=300, stale-while-revalidate=3600' : 'public, max-age=60',
    },
  });
}

// The newest posts of every blog (the page's list), from the stored state.
export async function recentPosts(env: { FEEDS: KVNamespace }, now = new Date()): Promise<StoredItem[]> {
  const state = parseAggregate(await env.FEEDS.get(KEY, 'text'));
  if (!state) return [];
  const since = new Date(now.getTime() - KEEP_MS).toISOString();
  return [...state.lines.values()].flatMap((line) => (JSON.parse(line.posts.split('\t')[0]!) as StoredItem[]).filter((p) => p.date >= since));
}

export async function runVectors(env: AiEnv): Promise<void> {
  if (!aiOn(env)) return;
  await ensureVectors(env, await recentPosts(env));
}
