import { encodeVector } from '../../src/lib/stories.ts';
import { DAY } from '../../src/lib/trending.ts';
import { AI_BATCH, aiOn, embed, modelOf, postText, type AiEnv } from './ai-classify.ts';
import { viaEdge, type Edge } from './edge.ts';
import { KEY } from './ingest.ts';
import { newestFirst, parseAggregate, readPosts, type StoredItem } from './store.ts';

// One embedding per recent post, kept so the page can group posts by meaning (src/lib/stories.ts). The grouping itself
// runs in the browser: comparing every post with every other is too much CPU for a scheduled run on the free plan.
//
// Stored as text: a header line `{"model":...}`, then one `link<TAB>date<TAB>base64` line per post. The date is kept so old
// vectors can be dropped without reading any posts.
export const VECTORS_KEY = 'vec:v2';
// The page looks at 7 days; one more day keeps the edge of that window covered between cron runs.
const KEEP_MS = 8 * DAY;

// Its own cron, so it gets its own CPU budget (see wrangler.jsonc): every ten minutes, between the other two.
export const VECTORS_CRON = '1-59/10 * * * *';
const CRON_EVERY_MS = 10 * 60 * 1000;
// A run reads the posts of this many sources, not all of them: parsing every source's posts costs about half of the free
// plan's 10 ms of CPU. The sources taken rotate with the clock, so a lap of all of them takes 47 / 12 runs, about 40 minutes,
// and no cursor has to be written.
export const SOURCES_PER_RUN = 12;

export interface VectorEntry {
  date: string;
  vector: string;
}

export interface VectorStore {
  model: string;
  vectors: Map<string, VectorEntry>;
}

export function parseVectors(text: string | null): VectorStore | null {
  if (!text) return null;
  const rows = text.split('\n');
  try {
    const { model } = JSON.parse(rows[0]!) as { model: string };
    const vectors = new Map<string, VectorEntry>();
    for (const row of rows.slice(1)) {
      const [link, date, vector] = row.split('\t');
      if (link && date && vector) vectors.set(link, { date, vector });
    }
    return { model, vectors };
  } catch {
    return null;
  }
}

export const serializeVectors = (store: VectorStore) =>
  [JSON.stringify({ model: store.model }), ...[...store.vectors].map(([link, v]) => `${link}\t${v.date}\t${v.vector}`)].join('\n');

// Embeds up to AI_BATCH of the given posts that have no vector yet (newest first, so a fresh install fills in a few laps)
// and forgets the vectors of posts that left the window. Never throws.
export async function ensureVectors(env: AiEnv, posts: StoredItem[], now = new Date()): Promise<void> {
  if (!aiOn(env)) return;
  try {
    const model = modelOf(env);
    const current = parseVectors(await env.FEEDS.get(VECTORS_KEY, 'text'));
    const known = current?.model === model ? current.vectors : new Map<string, VectorEntry>();
    // Stored dates are toISOString() output, so comparing the text sorts by time.
    const since = new Date(now.getTime() - KEEP_MS).toISOString();
    const until = new Date(now.getTime() + DAY).toISOString();
    const kept = new Map([...known].filter(([, v]) => v.date >= since));
    const missing = posts
      .filter((p) => /^https?:\/\//.test(p.link) && p.date >= since && p.date < until && !kept.has(p.link))
      .sort(newestFirst)
      .slice(0, AI_BATCH);
    if (!missing.length && kept.size === known.size && current?.model === model) return;
    if (missing.length) {
      const made = await embed(env, missing.map(postText));
      missing.forEach((p, i) => kept.set(p.link, { date: p.date, vector: encodeVector(made[i]!) }));
    }
    await env.FEEDS.put(VECTORS_KEY, serializeVectors({ model, vectors: kept }));
  } catch (err) {
    console.log(`vectors failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// GET /api/vectors: { model, vectors: { link: base64 } }. Empty until the first run has embedded something. Kept at the edge
// like /reads.json, so a crowd of readers costs one read of the stored vectors.
export async function serveVectors(
  request: Request,
  env: { FEEDS: KVNamespace },
  ctx: { waitUntil(promise: Promise<unknown>): void },
  cache?: Edge,
): Promise<Response> {
  return (await viaEdge(request, ctx, cache, async () => {
    const stored = parseVectors(await env.FEEDS.get(VECTORS_KEY, 'text'));
    const body = `{"model":${JSON.stringify(stored?.model ?? null)},"vectors":{${[...(stored?.vectors ?? [])].map(([l, v]) => `${JSON.stringify(l)}:"${v.vector}"`).join(',')}}}`;
    return new Response(body, {
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': stored ? 'public, max-age=300, stale-while-revalidate=3600' : 'public, max-age=60',
      },
    });
  }))!;
}

// The posts of the sources this run is responsible for, from the stored state. Which sources those are depends only on the
// time, so consecutive runs cover consecutive sources.
export async function recentPosts(env: { FEEDS: KVNamespace }, now = new Date()): Promise<StoredItem[]> {
  const state = parseAggregate(await env.FEEDS.get(KEY, 'text'));
  if (!state) return [];
  const lines = [...state.lines.values()];
  const first = (Math.floor(now.getTime() / CRON_EVERY_MS) * SOURCES_PER_RUN) % lines.length;
  const take = Math.min(SOURCES_PER_RUN, lines.length);
  return Array.from({ length: take }, (_, i) => lines[(first + i) % lines.length]!).flatMap((line) => readPosts(line.posts));
}

export async function runVectors(env: AiEnv): Promise<void> {
  if (!aiOn(env)) return;
  await ensureVectors(env, await recentPosts(env));
}
