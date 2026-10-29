import { KEY, READS_KEY, type StoredState } from './ingest.ts';

// Visitors share the same list, so it is kept at the edge for as long as the browser may keep it.
export const READS_MAX_AGE = 300;
const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': `public, max-age=${READS_MAX_AGE}` };

interface Edge {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
}

// /reads.json: the edge copy if there is one, else the ready-made body from KV, passed through unparsed.
// Until the cron has written that body (right after a deploy) it is built once from `aggregate` and stored.
// Returns null when there is no state at all, so the caller can ingest one source first.
export async function serveReadsJson(
  request: Request,
  env: { FEEDS: KVNamespace },
  ctx: { waitUntil(promise: Promise<unknown>): void },
  cache?: Edge,
): Promise<Response | null> {
  const edge = cache ?? (typeof caches === 'undefined' ? undefined : (caches as unknown as { default: Edge }).default);
  const hit = request.method === 'GET' ? await edge?.match(request) : undefined;
  if (hit) return hit;

  let body: BodyInit | null = await env.FEEDS.get(READS_KEY, 'stream');
  if (!body) {
    const state = await env.FEEDS.get<StoredState>(KEY, 'json');
    if (!state) return null;
    const text = JSON.stringify(state.reads);
    ctx.waitUntil(env.FEEDS.put(READS_KEY, text));
    body = text;
  }
  const response = new Response(body, { headers });
  if (edge && request.method === 'GET') ctx.waitUntil(edge.put(request, response.clone()));
  return response;
}
