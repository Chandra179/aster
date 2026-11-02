import { fetchFeedConditional, fetchWithRetry, FeedError, type FetchResult, type Source, type Validators } from '../../src/lib/feeds.ts';
import type { Lane, NewsSource } from '../../src/lib/news.ts';
import { NEWS_WINDOW_HOURS, encodeVector } from '../../src/lib/stories.ts';
import { DAY } from '../../src/lib/trending.ts';
import { aiOn, embed, estimateTokens, modelOf, postText } from './ai-classify.ts';
import { NEWS_DAILY_TOKEN_CAP, planEmbedding } from './embed-plan.ts';
import { refreshAfterMs, renderRss, RSS_ITEMS, type Env, type TtlBounds } from './ingest.ts';
import { viaEdge, type Edge } from './edge.ts';
import { publicError } from './public-error.ts';
import { utcDay } from './usage.ts';

// News Trending's data: general news feeds (and the Environment view's, told apart by `lane`), read by their own cron into D1, with one embedding per post. The page loads it
// only when the News view is opened (GET /api/news, then /api/news-vectors) and groups the posts in the browser, as for
// blogs (src/lib/stories.ts).
//
// Why not the blogs' pipeline: that one keeps everything in one KV value (1,000 writes a day for the whole site) and reads
// one source per five minutes. News is read every few minutes, its feeds are long, and nothing in it needs to outlive four
// days.

// Every two minutes, one feed: a lap of the news, environment and invention feeds (about 45) is about 1.5 hours. Its own cron, so it gets its own CPU budget.
export const NEWS_CRON = '*/2 * * * *';
// A news feed lists the newest posts first and is read often, so only the start of it is parsed. Guardian and New York
// Times feeds take 8 to 10 ms to parse whole and 3 ms at this size, against the 10 ms a scheduled run may use.
export const NEWS_FEED_CHARS = 40_000;
// Posts older than this are deleted. The page only asks for the last NEWS_WINDOW_HOURS.
const KEEP_MS = 4 * DAY;
const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;
// A feed is read again after a quarter of its usual gap between posts, kept between these limits.
export const NEWS_TTL: TtlBounds = { min: 15 * MINUTE, max: 2 * HOUR, fallback: 30 * MINUTE };
const RETRY_AFTER_MS = 30 * MINUTE;
const MAX_RETRY_AFTER_MS = DAY;
// A failed read is tried once more (after 5 s); the cron comes back to the feed anyway.
const RETRIES = 1;
const TITLE_MAX = 300;

export const newsOn = (env: Env): boolean => !!env.DB && aiOn(env);

interface FeedRow {
  name: string;
  checked_at: string | null;
  ok: number;
  error: string | null;
  ttl_ms: number | null;
  retry_at: string | null;
  etag: string | null;
  last_modified: string | null;
}

export type NewsFetcher = (source: Source, previous?: Validators, maxChars?: number) => Promise<FetchResult>;

const readFeed: NewsFetcher = (source, previous, maxChars = NEWS_FEED_CHARS) =>
  fetchWithRetry(source, { retries: RETRIES }, (s) => fetchFeedConditional(s, previous, { categorize: false, maxChars }));

const asSource = (f: NewsSource): Source => ({ name: f.name, siteUrl: f.siteUrl, feedUrl: f.feedUrl });

function isDue(row: FeedRow | undefined, now: number): boolean {
  if (!row?.checked_at) return true;
  if (row.retry_at && now < Date.parse(row.retry_at)) return false;
  return now - Date.parse(row.checked_at) >= (row.ok ? (row.ttl_ms ?? NEWS_TTL.fallback) : RETRY_AFTER_MS);
}

const iso = (ms: number) => new Date(ms).toISOString();

export interface NewsRun {
  // The feed this run read, if any was due.
  feed?: string;
  added: number;
  embedded: number;
}

// Reads the one most overdue feed whose time is up, stores its new posts, and embeds up to AI_BATCH posts that have no
// vector yet. Never throws: a failed read is recorded against the feed, and the cron simply runs again.
export async function runNews(env: Env, feeds: NewsSource[], fetcher: NewsFetcher = readFeed, now = new Date()): Promise<NewsRun> {
  const db = env.DB;
  if (!db || !aiOn(env)) return { added: 0, embedded: 0 };
  const run: NewsRun = { added: 0, embedded: 0 };
  try {
    const rows = new Map((await db.prepare('SELECT * FROM news_feeds').all<FeedRow>()).results.map((r) => [r.name, r]));
    const at = now.getTime();
    // The feed that has waited longest; one never read comes first.
    const checked = (f: NewsSource) => Date.parse(rows.get(f.name)?.checked_at ?? '') || 0;
    const pick = feeds.filter((f) => isDue(rows.get(f.name), at)).sort((a, b) => checked(a) - checked(b) || (a.name < b.name ? -1 : 1))[0];
    if (pick) {
      run.feed = pick.name;
      run.added = await readOne(db, pick, rows.get(pick.name), fetcher, at);
    }
  } catch (err) {
    console.log(`news failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  run.embedded = await embedPending(env, db, now.getTime());
  return run;
}

async function readOne(db: D1Database, feed: NewsSource, row: FeedRow | undefined, fetcher: NewsFetcher, at: number): Promise<number> {
  const checkedAt = iso(at);
  // Written first, so a run that dies (out of CPU time) leaves the feed waiting out its time instead of being picked again.
  await db.prepare('INSERT INTO news_feeds (name, checked_at) VALUES (?1, ?2) ON CONFLICT(name) DO UPDATE SET checked_at = ?2').bind(feed.name, checkedAt).run();
  const previous = row?.ok && (row.etag || row.last_modified) ? { etag: row.etag ?? undefined, lastModified: row.last_modified ?? undefined } : undefined;
  let result: FetchResult;
  try {
    result = await fetcher(asSource(feed), previous, feed.maxChars ?? NEWS_FEED_CHARS);
  } catch (err) {
    const wait = err instanceof FeedError ? err.retryAfterMs : undefined;
    const retryAt = wait && wait > RETRY_AFTER_MS ? iso(at + Math.min(wait, MAX_RETRY_AFTER_MS)) : null;
    await db.prepare('UPDATE news_feeds SET ok = 0, error = ?2, retry_at = ?3 WHERE name = ?1').bind(feed.name, err instanceof Error ? err.message : String(err), retryAt).run();
    return 0;
  }
  if (!result.items) {
    await db.prepare('UPDATE news_feeds SET ok = 1, error = NULL, retry_at = NULL WHERE name = ?1').bind(feed.name).run();
    return 0;
  }

  const since = iso(at - NEWS_WINDOW_HOURS * HOUR);
  const until = iso(at + DAY);
  // Some feeds list posts from months ago next to today's.
  const recent = result.items.filter((i) => iso(i.date.getTime()) >= since && iso(i.date.getTime()) < until);
  const known = new Set((await db.prepare('SELECT link FROM news_posts WHERE outlet = ?1 AND date >= ?2').bind(feed.outlet, since).all<{ link: string }>()).results.map((r) => r.link));
  const added = recent.filter((i) => !known.has(i.link));
  const ttl = refreshAfterMs(result.items.map((i) => ({ date: iso(i.date.getTime()) })), added.length > 0, NEWS_TTL);
  await db.batch([
    ...added.map((i) =>
      db
        .prepare('INSERT OR IGNORE INTO news_posts (link, outlet, section, lane, title, summary, date) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)')
        .bind(i.link, feed.outlet, feed.section, feed.lane ?? 'news', i.title.slice(0, TITLE_MAX), i.summary, iso(i.date.getTime())),
    ),
    db
      .prepare('UPDATE news_feeds SET ok = 1, error = NULL, retry_at = NULL, ttl_ms = ?2, etag = ?3, last_modified = ?4 WHERE name = ?1')
      .bind(feed.name, ttl, result.etag ?? null, result.lastModified ?? null),
    db.prepare('DELETE FROM news_posts WHERE date < ?1').bind(iso(at - KEEP_MS)),
  ]);
  return added.length;
}

// How many un-embedded posts a run looks at to pick its batch (normally a few; after a model change or a first fill, many).
const MISSING_SCAN = 200;

// Embeds the newest posts that have no vector made by the current model, within today's token ceiling, and retries posts that
// failed before one at a time (embed-plan.ts). Never throws.
async function embedPending(env: Env, db: D1Database, at: number): Promise<number> {
  try {
    const model = modelOf(env);
    const day = utcDay(at);
    const used = await db.prepare('SELECT tokens FROM ai_usage WHERE day = ?1 AND kind = ?2').bind(day, 'news').first<{ tokens: number }>();
    const left = Math.max(0, NEWS_DAILY_TOKEN_CAP - (used?.tokens ?? 0));
    const missing = (
      await db
        .prepare('SELECT link, title, summary, embed_failed_at AS failed_at FROM news_posts WHERE date >= ?1 AND (vector IS NULL OR model IS NOT ?2) ORDER BY date DESC LIMIT ?3')
        .bind(iso(at - NEWS_WINDOW_HOURS * HOUR), model, MISSING_SCAN)
        .all<{ link: string; title: string; summary: string; failed_at: string | null }>()
    ).results;
    const { fresh, retry } = planEmbedding(missing, (p) => p.failed_at ?? undefined, at, left);
    // Said once an hour (the cron runs every two minutes), not on every run.
    if (missing.length && !fresh.length && !retry && left <= 0 && new Date(at).getUTCMinutes() < 2) console.log('news vectors: the daily token ceiling is reached');
    let embedded = 0;
    for (const batch of [fresh, retry ? [retry] : []]) {
      if (batch.length) embedded += await embedBatch(env, db, batch, model, day, at);
    }
    return embedded;
  } catch (err) {
    console.log(`news vectors failed: ${err instanceof Error ? err.message : String(err)}`);
    return 0;
  }
}

async function embedBatch(env: Env, db: D1Database, batch: { link: string; title: string; summary: string }[], model: string, day: string, at: number): Promise<number> {
  const texts = batch.map(postText);
  // Counted before the call, so a call that fails (and may still be billed) is counted too. Rows of earlier days are dropped.
  await db.batch([
    db.prepare('INSERT INTO ai_usage (day, kind, tokens) VALUES (?1, ?2, ?3) ON CONFLICT (day, kind) DO UPDATE SET tokens = tokens + ?3').bind(day, 'news', estimateTokens(texts)),
    db.prepare('DELETE FROM ai_usage WHERE day < ?1').bind(utcDay(at - 3 * DAY)),
  ]);
  try {
    const made = await embed(env, texts);
    await db.batch(batch.map((p, i) => db.prepare('UPDATE news_posts SET vector = ?1, model = ?2, embed_failed_at = NULL WHERE link = ?3').bind(encodeVector(made[i]!), model, p.link)));
    return batch.length;
  } catch (err) {
    console.log(`news vectors failed: ${err instanceof Error ? err.message : String(err)}`);
    // Marked, so these posts are not picked again at once; after a while each is tried on its own.
    await db.batch(batch.map((p) => db.prepare('UPDATE news_posts SET embed_failed_at = ?1 WHERE link = ?2').bind(iso(at), p.link)));
    return 0;
  }
}

const CACHE_CONTROL = 'public, max-age=300, stale-while-revalidate=3600';
const headers = (full: boolean) => ({ 'content-type': 'application/json; charset=utf-8', 'cache-control': full ? CACHE_CONTROL : 'public, max-age=60' });

// The body of /api/news: the posts since `since`, newest first, and each feed's last read, so the page can tell a feed that failed
// from one that is quiet (24 small rows). `any` is false when there are no posts, which is only cached for a minute.
async function postsBody(db: D1Database, since: string): Promise<{ body: string; any: boolean }> {
  const rows = (await db.prepare('SELECT link, outlet AS source, section, lane, title, summary, date FROM news_posts WHERE date >= ?1 ORDER BY date DESC').bind(since).all()).results;
  const feeds = (await db.prepare('SELECT name, ok, error, checked_at FROM news_feeds').all<{ name: string; ok: number | null; error: string | null; checked_at: string | null }>()).results.map((f) => ({ ...f, error: publicError(f.error) }));
  return { body: JSON.stringify({ items: rows, feeds }), any: rows.length > 0 };
}

// The body of /api/news-vectors: { model, vectors: { link: base64 } } for the posts since `since` that the current model embedded.
async function vectorsBody(db: D1Database, since: string, model: string): Promise<{ body: string; any: boolean }> {
  const rows = (await db.prepare('SELECT link, vector FROM news_posts WHERE date >= ?1 AND model IS ?2 AND vector IS NOT NULL').bind(since, model).all<{ link: string; vector: string }>()).results;
  const any = rows.length > 0;
  return { body: `{"model":${JSON.stringify(any ? model : null)},"vectors":{${rows.map((r) => `${JSON.stringify(r.link)}:"${r.vector}"`).join(',')}}}`, any };
}

// GET /api/news (the last 48 hours of posts, without vectors, and the state of each feed) and GET /api/news-vectors ({ model, vectors: { link: base64 } }),
// kept at the edge for five minutes like /reads.json so a crowd of readers costs one query. Two requests so the list can be
// drawn before the vectors have arrived. 404 where news is not set up.
export async function serveNews(
  request: Request,
  env: Env,
  ctx: { waitUntil(promise: Promise<unknown>): void },
  kind: 'posts' | 'vectors' | 'status',
  cache?: Edge,
  now = new Date(),
): Promise<Response> {
  // GET /api/news-status: whether news is set up, from the settings alone. The page shows the News chip only if it is, so
  // a visitor who never opens News does not download any news.
  if (kind === 'status') return new Response(JSON.stringify({ on: newsOn(env) }), { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
  if (!newsOn(env)) return new Response('{"items":[]}', { status: 404, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
  return (await viaEdge(request, ctx, cache, async () => {
    const since = iso(now.getTime() - NEWS_WINDOW_HOURS * HOUR);
    const { body, any } = kind === 'posts' ? await postsBody(env.DB!, since) : await vectorsBody(env.DB!, since, modelOf(env));
    return new Response(body, { headers: headers(any) });
  }))!;
}

// One feed per lane for readers: /reads/news.xml, /reads/environment.xml and /reads/invention.xml, the newest RSS_ITEMS posts of
// the last NEWS_WINDOW_HOURS, from the same table as the page. Kept at the edge for five minutes like /api/news. 404 where
// news is not set up; a lane with no posts yet is an empty feed that is only cached for a minute.
export const LANE_FEED_PATHS: Record<string, Lane> = { '/reads/news.xml': 'news', '/reads/environment.xml': 'environment', '/reads/invention.xml': 'invention' };
const LANE_TITLES: Record<Lane, [string, string]> = {
  news: ['Reads: News', 'Latest general news from the outlets Reads follows.'],
  environment: ['Reads: Environment', 'Latest environment and climate news from the outlets Reads follows.'],
  invention: ['Reads: Invention', 'Latest posts about inventions and engineering from the outlets Reads follows.'],
};

export async function serveLaneRss(
  request: Request,
  env: Env,
  ctx: { waitUntil(promise: Promise<unknown>): void },
  lane: Lane,
  cache?: Edge,
  now = new Date(),
): Promise<Response> {
  if (!newsOn(env)) return new Response('Not set up', { status: 404, headers: { 'cache-control': 'no-store' } });
  return (await viaEdge(request, ctx, cache, async () => {
    const since = iso(now.getTime() - NEWS_WINDOW_HOURS * HOUR);
    const rows = (await env.DB!.prepare('SELECT outlet AS source, title, link, date, summary FROM news_posts WHERE lane = ?1 AND date >= ?2 ORDER BY date DESC LIMIT ?3').bind(lane, since, RSS_ITEMS).all<{ source: string; title: string; link: string; date: string; summary: string }>()).results;
    const [title, description] = LANE_TITLES[lane];
    const body = renderRss(rows, env.SITE_URL, now, { title, description });
    return new Response(body, {
      headers: { 'content-type': 'application/rss+xml; charset=utf-8', 'cache-control': rows.length ? CACHE_CONTROL : 'public, max-age=60' },
    });
  }))!;
}
