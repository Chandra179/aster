import { USER_AGENT } from '../../src/lib/feeds.ts';
import { BLUESKY, normalizeSearch, type SocialPost } from '../../src/lib/bluesky.ts';
import { json, readTextUpTo, sameOrigin } from './http.ts';

const WINDOW = 24 * 60 * 60 * 1000;

function object(x: unknown): x is Record<string, unknown> {
  return !!x && typeof x === 'object' && !Array.isArray(x);
}

// Accept only original public posts. Build a stable permalink from the AT URI,
// never from an external link embedded in the text.
export function parsePosts(data: unknown, now: number): SocialPost[] {
  if (!object(data) || !Array.isArray(data.posts)) throw new Error('Invalid Bluesky response');
  const posts = new Map<string, SocialPost>();
  for (const p of data.posts) {
    if (!object(p) || !object(p.record) || !object(p.author) || typeof p.uri !== 'string') continue;
    const { record, author } = p;
    if (record.reply || record.$type !== 'app.bsky.feed.post' || typeof record.text !== 'string') continue;
    if (typeof record.createdAt !== 'string' || typeof author.handle !== 'string' || !/^[a-z0-9.-]+$/i.test(author.handle)) continue;
    if ([p.labels, author.labels, object(record.labels) && record.labels.values].some((v) => Array.isArray(v) && v.length)) continue;
    const match = /^at:\/\/(did:(?:plc|web):[a-zA-Z0-9.:-]+)\/app\.bsky\.feed\.post\/([a-z0-9]+)$/i.exec(p.uri);
    if (!match || match[1] !== author.did) continue;
    const at = Date.parse(record.createdAt);
    const text = record.text.replace(/\s+/g, ' ').trim();
    if (!text || !Number.isFinite(at) || at < now - WINDOW || at > now) continue;
    const link = `https://bsky.app/profile/${match[1]}/post/${match[2]}`;
    const excerpt = Array.from(text);
    posts.set(link, {
      link, source: BLUESKY, date: new Date(at).toISOString(),
      title: `@${author.handle} · ${excerpt.slice(0, 200).join('')}${excerpt.length > 200 ? '…' : ''}`,
      summary: '',
    });
  }
  return [...posts.values()].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 10);
}

export async function searchBluesky(
  request: Request,
  limiter: RateLimit | undefined,
  get: (url: string, init: RequestInit) => Promise<Response> = fetch,
  now = Date.now(),
): Promise<Response> {
  if (request.method !== 'POST') return json({ error: 'POST required' }, 405, { allow: 'POST' });
  if (!sameOrigin(request)) return json({ error: 'Forbidden' }, 403);
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') return json({ error: 'Expected JSON' }, 415);
  const raw = await readTextUpTo(request, 512);
  if (raw === null) return json({ error: 'Too large' }, 413);
  let input: unknown;
  try {
    input = JSON.parse(raw);
  } catch {
    return json({ error: 'Invalid JSON' }, 400);
  }
  const q = object(input) && normalizeSearch(input.q);
  if (!q) return json({ error: 'Invalid search' }, 400);
  if (!limiter) return json({ error: 'Search disabled' }, 503);

  let stage = 'limiter';
  try {
    const key = request.headers.get('CF-Connecting-IP') ?? 'local';
    if (!(await limiter.limit({ key })).success) return json({ error: 'Slow down' }, 429);
    // The cached public host returns 403 for searchPosts. Use the direct AppView for anonymous search.
    const url = new URL('https://api.bsky.app/xrpc/app.bsky.feed.searchPosts');
    url.search = new URLSearchParams({ q, sort: 'latest', since: new Date(now - WINDOW).toISOString(), limit: '25' }).toString();
    stage = 'connection';
    const res = await get(url.toString(), {
      headers: { accept: 'application/json', 'user-agent': USER_AGENT },
      // Our Workers compatibility date rejects 'error'. Manual returns 3xx to the !ok check below.
      signal: AbortSignal.timeout(6000), redirect: 'manual',
    });
    if (!res.ok) return json({ error: 'Search unavailable' }, res.status === 429 ? 429 : 502, {
      'X-Bluesky-Error': 'upstream ' + res.status,
    });
    stage = 'response';
    return json({ items: parsePosts(await res.json(), now) });
  } catch {
    return json({ error: 'Search unavailable' }, 502, { 'X-Bluesky-Error': stage });
  }
}
