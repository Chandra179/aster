import { USER_AGENT } from '../../../src/lib/feeds/feeds.ts';
import { BLUESKY, normalizeSearch, type SocialPost } from '../../../src/lib/social/bluesky.ts';
import { json, readTextUpTo, sameOrigin } from '../platform/http.ts';

const WINDOW = 24 * 60 * 60 * 1000;

function object(x: unknown): x is Record<string, unknown> {
  return !!x && typeof x === 'object' && !Array.isArray(x);
}

// Keep query parameters intact. A fragment alone does not identify another article.
function destination(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value) || value.length > 2048) return;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.hostname === 'bsky.app') return;
    url.hash = '';
    return url.href;
  } catch {
    return;
  }
}

function clean(text: string): string {
  const plain = text.replace(/(?:https?:\/\/|www\.)\S+|\b[a-z0-9.-]+\.[a-z]{2,}\/\S*/gi, ' ')
    .replace(/\s+/g, ' ').trim().replace(/^[\s|·–—-]+|[\s|·–—-]+$/gu, '');
  if (!/[\p{L}\p{N}]/u.test(plain) || /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(plain)) return '';
  const chars = Array.from(plain);
  return chars.slice(0, 200).join('') + (chars.length > 200 ? '…' : '');
}

function preview(post: Record<string, unknown>, record: Record<string, unknown>, raw: string) {
  // Prefer the attached card, then full targets from link facets over shortened display text.
  const embed = object(post.embed) ? post.embed : record.embed;
  const card = object(embed) && object(embed.external) ? embed.external : undefined;
  const url = destination(card?.uri);
  if (url) return { url, title: typeof card?.title === 'string' ? clean(card.title) : '' };
  const links = new Set<string>();
  for (const facet of Array.isArray(record.facets) ? record.facets : []) {
    if (!object(facet) || !Array.isArray(facet.features)) continue;
    for (const feature of facet.features) {
      if (!object(feature) || feature.$type !== 'app.bsky.richtext.facet#link') continue;
      const target = destination(feature.uri);
      if (target) links.add(target);
    }
  }
  if (!links.size) {
    for (const token of raw.match(/https?:\/\/\S+/gi) ?? []) {
      if (/(…|\.\.\.)$/.test(token)) continue;
      const target = destination(token.replace(/[.,!;]+$/, ''));
      if (target) links.add(target);
    }
  }
  if (links.size === 1) return { url: [...links][0], title: '' };
}

// Accept only original public posts. Build a stable permalink from the AT URI,
// never from an external link embedded in the text.
export function originals(data: unknown, now: number) {
  if (!object(data) || !Array.isArray(data.posts)) throw new Error('Invalid Bluesky response');
  const posts = new Map<string, { item: SocialPost; did: string; langs: string[] }>();
  for (const p of data.posts) {
    if (!object(p) || !object(p.record) || !object(p.author) || typeof p.uri !== 'string') continue;
    const { record, author } = p;
    if (record.reply || record.$type !== 'app.bsky.feed.post' || typeof record.text !== 'string') continue;
    if (typeof record.createdAt !== 'string' || typeof author.handle !== 'string' || !/^[a-z0-9.-]+$/i.test(author.handle)) continue;
    if ([p.labels, author.labels, object(record.labels) && record.labels.values].some((v) => Array.isArray(v) && v.length)) continue;
    const match = /^at:\/\/(did:(?:plc|web):[a-zA-Z0-9.:-]+)\/app\.bsky\.feed\.post\/([a-z0-9]+)$/i.exec(p.uri);
    if (!match || match[1] !== author.did) continue;
    const at = Date.parse(record.createdAt);
    if (!Number.isFinite(at) || at < now - WINDOW || at > now) continue;
    const link = `https://bsky.app/profile/${match[1]}/post/${match[2]}`;
    const text = clean(record.text);
    const external = preview(p, record, record.text);
    const headline = external?.title || text;
    if (!headline) continue;
    const handle = author.handle;
    posts.set(link, { did: match[1], langs: Array.isArray(record.langs) ? record.langs.filter((l): l is string => typeof l === 'string') : [], item: {
      link, source: BLUESKY, date: new Date(at).toISOString(),
      title: `@${handle} · ${headline}`,
      summary: text !== headline ? text : '',
      discussion: { author: handle, text, ...(external && { external }), accounts: 1, posts: [{ author: handle, link }] },
    } });
  }

  return [...posts.values()].sort((a, b) => b.item.date.localeCompare(a.item.date));
}

export function parsePosts(data: unknown, now: number): SocialPost[] {
  // Count accounts by DID, even if one account shares the same article several times.
  const groups = new Map<string, { item: SocialPost; authors: Set<string> }>();
  for (const { item, did } of originals(data, now)) {
    const key = item.discussion.external?.url ?? item.link;
    const group = groups.get(key);
    if (!group) {
      groups.set(key, { item, authors: new Set([did]) });
      continue;
    }
    group.authors.add(did);
    group.item.discussion.accounts = group.authors.size;
    group.item.discussion.posts.push(...item.discussion.posts);
  }
  return [...groups.values()].slice(0, 10).map(({ item }) => item);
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
    stage = 'connection';
    const res = await fetchBluesky(q, now, get);
    if (!res.ok) return json({ error: 'Search unavailable' }, res.status === 429 ? 429 : 502, {
      'X-Bluesky-Error': 'upstream ' + res.status,
    });
    stage = 'response';
    return json({ items: parsePosts(await res.json(), now) });
  } catch {
    return json({ error: 'Search unavailable' }, 502, { 'X-Bluesky-Error': stage });
  }
}

export function fetchBluesky(q: string, now: number, get: (url: string, init: RequestInit) => Promise<Response> = fetch) {
  // The cached public host returns 403 for searchPosts. Use the direct AppView for anonymous search.
  const url = new URL('https://api.bsky.app/xrpc/app.bsky.feed.searchPosts');
  url.search = new URLSearchParams({ q, sort: 'latest', since: new Date(now - WINDOW).toISOString(), limit: '25' }).toString();
  return get(url.toString(), {
    headers: { accept: 'application/json', 'user-agent': USER_AGENT },
    // Our Workers compatibility date rejects 'error'. Manual returns 3xx to the !ok check below.
    signal: AbortSignal.timeout(6000), redirect: 'manual',
  });
}
