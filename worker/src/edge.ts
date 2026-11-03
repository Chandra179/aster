// The edge copy (Cloudflare's Cache API) that keeps a crowd of readers down to one KV or D1 read, for the public JSON endpoints.
export interface Edge {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
}

const defaultEdge = (): Edge | undefined => (typeof caches === 'undefined' ? undefined : (caches as unknown as { default: Edge }).default);

// The edge copy is kept under the path and an optional server-defined revision. Under the full URL anyone could add
// ?a=1, ?a=2, ... and get an uncached KV or D1 read every time. None of these endpoints takes a caller query string.
export function cacheKey(request: Request, revision?: string): Request {
  const url = new URL(request.url);
  const key = new URL(`${url.origin}${url.pathname}`);
  if (revision !== undefined) key.searchParams.set('revision', revision);
  return new Request(key);
}

// GET and HEAD answer from the edge copy when there is one; only a GET stores one. `build` makes the response on a miss and
// may return null (nothing to serve yet), which is passed on and not stored; an error response is not stored either. Any other method is not cached at all.
export async function viaEdge(
  request: Request,
  ctx: { waitUntil(promise: Promise<unknown>): void },
  cache: Edge | undefined,
  build: () => Promise<Response | null>,
  revision?: string,
): Promise<Response | null> {
  const edge = cache ?? defaultEdge();
  const key = cacheKey(request, revision);
  const hit = request.method === 'GET' || request.method === 'HEAD' ? await edge?.match(key) : undefined;
  if (hit) return hit;
  const response = await build();
  if (response?.ok && edge && request.method === 'GET') ctx.waitUntil(edge.put(key, response.clone()));
  return response;
}
