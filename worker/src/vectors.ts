import { encodeVector } from '../../src/lib/stories.ts';
import { DAY } from '../../src/lib/trending.ts';
import { aiOn, embed, estimateTokens, modelOf, postText, type AiEnv } from './ai-classify.ts';
import { viaEdge, type Edge } from './edge.ts';
import { planEmbedding, tokensLeft, VECTORS_DAILY_TOKEN_CAP, type TokenUse } from './embed-plan.ts';
import { KEY } from './ingest.ts';
import { newestFirst, parseAggregate, readPosts, type StoredItem } from './store.ts';
import { utcDay } from './usage.ts';

// One embedding per recent post, kept so the page can group posts by meaning (src/lib/stories.ts). The grouping itself
// runs in the browser: comparing every post with every other is too much CPU for a scheduled run on the free plan.
//
// Stored as text: a header line `{"model":...}`, then one `link<TAB>date<TAB>base64` line per post. The date is kept so old
// vectors can be dropped without reading any posts. The header also holds what the embedding guard needs (embed-plan.ts):
// `usage`, the estimated tokens sent today, and `failed`, when each post last failed to embed. They live here and not under
// their own key because a KV write is the scarcest thing on the free plan, and this blob is written anyway.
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
  usage?: TokenUse;
  failed?: Record<string, string>;
}

export function parseVectors(text: string | null): VectorStore | null {
  if (!text) return null;
  const rows = text.split('\n');
  try {
    const { model, usage, failed } = JSON.parse(rows[0]!) as { model: string; usage?: TokenUse; failed?: Record<string, string> };
    const vectors = new Map<string, VectorEntry>();
    for (const row of rows.slice(1)) {
      const [link, date, vector] = row.split('\t');
      if (link && date && vector) vectors.set(link, { date, vector });
    }
    return { model, vectors, usage, failed };
  } catch {
    return null;
  }
}

export const serializeVectors = (store: VectorStore) =>
  [JSON.stringify({ model: store.model, usage: store.usage, failed: store.failed && Object.keys(store.failed).length ? store.failed : undefined }), ...[...store.vectors].map(([link, v]) => `${link}\t${v.date}\t${v.vector}`)].join('\n');

// Embeds the given posts that have no vector yet (newest first, one batch per run, so a fresh install fills in a few laps),
// within today's token ceiling, retries posts that failed before one at a time (embed-plan.ts), and forgets the vectors of
// posts that left the window. Never throws.
export async function ensureVectors(env: AiEnv, posts: StoredItem[], now = new Date()): Promise<void> {
  if (!aiOn(env)) return;
  try {
    const model = modelOf(env);
    const current = parseVectors(await env.FEEDS.get(VECTORS_KEY, 'text'));
    const sameModel = current?.model === model;
    const known = sameModel ? current.vectors : new Map<string, VectorEntry>();
    const failed = new Map(Object.entries(sameModel ? (current.failed ?? {}) : {}));
    // Stored dates are toISOString() output, so comparing the text sorts by time.
    const since = new Date(now.getTime() - KEEP_MS).toISOString();
    const until = new Date(now.getTime() + DAY).toISOString();
    const kept = new Map([...known].filter(([, v]) => v.date >= since));
    // A failure mark older than a day is forgotten (the post is tried again as a new one), so the marks cannot pile up.
    const forgetBefore = new Date(now.getTime() - DAY).toISOString();
    const marks = failed.size;
    for (const [link, at] of failed) if (at < forgetBefore || kept.has(link)) failed.delete(link);

    const day = utcDay(now.getTime());
    const missing = posts
      .filter((p) => /^https?:\/\//.test(p.link) && p.date >= since && p.date < until && !kept.has(p.link))
      .sort(newestFirst);
    const { fresh, retry } = planEmbedding(missing, (p) => failed.get(p.link), now.getTime(), tokensLeft(current?.usage, day, VECTORS_DAILY_TOKEN_CAP));
    let tokens = current?.usage?.day === day ? current.usage.tokens : 0;
    let changed = !sameModel || kept.size !== known.size || failed.size !== marks;
    for (const batch of [fresh, retry ? [retry] : []]) {
      if (!batch.length) continue;
      const texts = batch.map(postText);
      // Counted before the call, so a call that fails (and may still be billed) is counted too.
      tokens += estimateTokens(texts);
      changed = true;
      try {
        const made = await embed(env, texts);
        batch.forEach((p, i) => {
          kept.set(p.link, { date: p.date, vector: encodeVector(made[i]!) });
          failed.delete(p.link);
        });
      } catch (err) {
        console.log(`vectors failed: ${err instanceof Error ? err.message : String(err)}`);
        for (const p of batch) failed.set(p.link, now.toISOString());
      }
    }
    if (!changed) return;
    await env.FEEDS.put(VECTORS_KEY, serializeVectors({ model, vectors: kept, usage: { day, tokens }, failed: Object.fromEntries(failed) }));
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
