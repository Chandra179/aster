import type { Source } from '../../src/lib/feeds.ts';
import { HEAD_KEY, KEY, READS_KEY, buildReads, headOf, type Reads, type StoredAggregate } from './ingest.ts';

// Visitors share the same list, so it is kept at the edge for as long as the browser may keep it.
export const READS_MAX_AGE = 300;
// After that the browser still shows its old copy at once and fetches a fresh one in the background.
export const READS_STALE = 86400;
const headers = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': `public, max-age=${READS_MAX_AGE}, stale-while-revalidate=${READS_STALE}`,
};

interface Edge {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
}

// The list built from the stored per-source state, for when the ready-made copy has not been written yet. Older
// stored states carry the list themselves. Returns null when nothing is stored at all.
export async function readsFromAggregate(env: { FEEDS: KVNamespace }, list: Source[]): Promise<Reads | null> {
  const state = await env.FEEDS.get<StoredAggregate & { reads?: Reads }>(KEY, 'json');
  return state ? (state.reads ?? buildReads(state.sources, list)) : null;
}

// /reads.json (all posts) or /reads-head.json (the newest few): the edge copy if there is one, else the ready-made
// body from KV, passed through unparsed. Until the cron has written that body (right after a deploy) it is built once
// from `aggregate` and stored. Returns null when there is no state at all, so the caller can ingest one source first.
export async function serveReadsJson(
  request: Request,
  env: { FEEDS: KVNamespace },
  ctx: { waitUntil(promise: Promise<unknown>): void },
  cache?: Edge,
  kind: 'full' | 'head' = 'full',
  list: Source[] = [],
): Promise<Response | null> {
  const edge = cache ?? (typeof caches === 'undefined' ? undefined : (caches as unknown as { default: Edge }).default);
  const hit = request.method === 'GET' ? await edge?.match(request) : undefined;
  if (hit) return hit;

  const key = kind === 'head' ? HEAD_KEY : READS_KEY;
  let body: BodyInit | null = await env.FEEDS.get(key, 'stream');
  if (!body) {
    const reads = await readsFromAggregate(env, list);
    if (!reads) return null;
    const text = JSON.stringify(kind === 'head' ? headOf(reads) : reads);
    ctx.waitUntil(env.FEEDS.put(key, text));
    body = text;
  }
  const response = new Response(body, { headers });
  if (edge && request.method === 'GET') ctx.waitUntil(edge.put(request, response.clone()));
  return response;
}
