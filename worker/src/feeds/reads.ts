import type { Source } from '../../../src/lib/feeds/feeds.ts';
import { viaEdge, type Edge } from '../platform/edge.ts';
import { BLOG_FEED_PREFIX, feedSlug, TOPIC_FEED_PREFIX } from '../../../src/lib/feeds/feed-slug.ts';
import { OTHER_TOPIC, topicsOrOther } from '../../../src/lib/feeds/filters.ts';
import { TOPICS, topLevel } from '../../../src/lib/feeds/categories.ts';
import type { Env } from '../env.ts';
import { runIngest } from './ingest.ts';
import { renderRss, RSS_ITEMS } from './rss.ts';
import { HEAD_KEY, KEY, newestFirst, parseAggregate, publishedTexts, READS_KEY, type Reads } from './store.ts';

// Visitors share the same list, so it is kept at the edge for as long as the browser may keep it.
export const READS_MAX_AGE = 300;
// After that the browser still shows its old copy at once and fetches a fresh one in the background.
export const READS_STALE = 86400;
const headers = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': `public, max-age=${READS_MAX_AGE}, stale-while-revalidate=${READS_STALE}`,
};
// A source removal must also bypass edge copies left by earlier deployments. Caller query strings still cannot bust it.
const sourceRevision = (list: Source[]) => JSON.stringify(list.map((s) => s.name));

// The list joined from the stored per-source text, for when the ready-made copy has not been written yet. Returns
// null when nothing is stored in the current format.
export async function readsFromAggregate(env: { FEEDS: KVNamespace }, list: Source[], kind: 'full' | 'head' = 'full'): Promise<string | null> {
  const prev = parseAggregate(await env.FEEDS.get(KEY, 'text'));
  if (!prev) return null;
  const texts = publishedTexts(list, prev.lines);
  return kind === 'head' ? texts.head : texts.full;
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
  return viaEdge(request, ctx, cache, async () => {
    const key = kind === 'head' ? HEAD_KEY : READS_KEY;
    let body: BodyInit | null = await env.FEEDS.get(key, 'stream');
    if (!body) {
      const text = await readsFromAggregate(env, list, kind);
      if (text === null) return null;
      ctx.waitUntil(env.FEEDS.put(key, text));
      body = text;
    }
    return new Response(body, { headers });
  }, sourceRevision(list));
}

const NOT_READY = () => new Response('Feed not ready yet. Try again in a few minutes.', { status: 503, headers: { 'retry-after': '300' } });

// /reads.xml: the newest posts of the head copy as RSS, kept at the edge like the JSON (the feed readers that poll it, and
// anyone who wants to, would otherwise cost a KV read each). Right after a deploy, one source is ingested on the spot; until
// there is anything to show it is a 503, which is not stored.
export async function serveRss(
  request: Request,
  env: Env,
  ctx: { waitUntil(promise: Promise<unknown>): void },
  list: Source[],
  cache?: Edge,
  ingest: (env: Env, list: Source[]) => Promise<unknown> = runIngest,
  now = new Date(),
): Promise<Response> {
  const res = await viaEdge(request, ctx, cache, async () => {
    // The feed is the newest posts of the head copy, so nothing but that small list is read.
    let text = await env.FEEDS.get(HEAD_KEY);
    if (!text) {
      text = await readsFromAggregate(env, list, 'head');
      if (!text && (await ingest(env, list).catch(() => null))) text = await env.FEEDS.get(HEAD_KEY);
    }
    if (!text) return null;
    const newest = (JSON.parse(text) as Reads).items.sort(newestFirst).slice(0, RSS_ITEMS);
    return new Response(renderRss(newest, env.SITE_URL, now), {
      headers: { 'content-type': 'application/rss+xml; charset=utf-8', 'cache-control': `public, max-age=${READS_MAX_AGE}` },
    });
  }, sourceRevision(list));
  return res ?? NOT_READY();
}

// /reads/topic/<topic>.xml and /reads/blog/<blog>.xml: the newest posts of one topic (as the page's topic chips count them) or
// one blog, from the same ready-made list as /reads.json, at the edge under their own path like /reads.xml. Only the topics and
// blogs that exist have a feed, so a made-up address is a 404 that costs no KV read and is not stored.
export async function serveFilteredRss(
  request: Request,
  env: Env,
  ctx: { waitUntil(promise: Promise<unknown>): void },
  list: Source[],
  cache?: Edge,
  now = new Date(),
): Promise<Response> {
  const { pathname } = new URL(request.url);
  const isTopic = pathname.startsWith(TOPIC_FEED_PREFIX);
  const slug = pathname.slice((isTopic ? TOPIC_FEED_PREFIX : BLOG_FEED_PREFIX).length).replace(/\.xml$/, '');
  const name = isTopic ? [...TOPICS, OTHER_TOPIC].find((t) => feedSlug(t) === slug) : list.find((s) => feedSlug(s.name) === slug)?.name;
  if (!name || !slug) return new Response('No such feed', { status: 404, headers: { 'cache-control': 'no-store' } });
  const fallback = new Map(list.map((s) => [s.name, s.category ?? '']));
  const res = await viaEdge(request, ctx, cache, async () => {
    const text = (await env.FEEDS.get(READS_KEY)) ?? (await readsFromAggregate(env, list));
    if (!text) return null;
    const items = (JSON.parse(text) as Reads).items;
    const mine = items
      .filter((i) => (isTopic ? topicsOrOther(topLevel(i.categories ?? [fallback.get(i.source) ?? ''])).includes(name) : i.source === name))
      .sort(newestFirst)
      .slice(0, RSS_ITEMS);
    const channel = {
      title: `Reads: ${name}`,
      description: isTopic ? `Latest ${name} posts from engineering blogs.` : `Latest posts from ${name}.`,
    };
    return new Response(renderRss(mine, env.SITE_URL, now, channel), {
      headers: { 'content-type': 'application/rss+xml; charset=utf-8', 'cache-control': `public, max-age=${READS_MAX_AGE}` },
    });
  }, sourceRevision(list));
  return res ?? NOT_READY();
}
