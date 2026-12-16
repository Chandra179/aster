import { getSessionUser, type AuthEnv } from './auth.ts';
import { checkFeedUrl } from '../../src/lib/feed-url.ts';
import { FeedError, USER_AGENT, limitFeedText, parseFeedWithTitle } from '../../src/lib/feeds.ts';
import { json, readTextUpTo, sameOrigin, sha256Hex } from './http.ts';
import { BadRequest } from './state.ts';
import { limitOf, takeBoth, utcDay } from './usage.ts';
import { CRASH_ERROR, type StoredItem } from './ingest.ts';

// Feeds a signed-in user adds themselves. Subscriptions are private to the user; the fetch state and the
// fetched posts are shared by everyone who follows the same URL, so each feed is fetched once.

export const MAX_FEEDS = 20;
// Every address that is not already stored is fetched and written to KV, and the free plan allows 1,000 KV writes a day for the
// whole site. MAX_FEEDS only counts feeds followed right now, so adding and removing could go on without end; these cap how
// many fetches a day an account (and all accounts together) may start. Followed feeds that are still fresh cost nothing.
export const FEED_ADDS_PER_USER_DAY = 30;
export const FEED_ADDS_SITE_DAY = 150;
const MAX_LABEL_LENGTH = 60;
const MAX_BODY_BYTES = 8 * 1024;
export const MAX_FEED_BYTES = 1024 * 1024;
const FETCH_TIMEOUT_MS = 8_000;
const MAX_REDIRECTS = 3;
const ITEMS_PER_FEED = 50;
const MAX_ITEMS_RETURNED = 500;
// A feed that fetched fine is refreshed every 3 hours; a failing one backs off from 15 minutes up to a day.
export const FRESH_MS = 3 * 60 * 60 * 1000;
export const RETRY_BASE_MS = 15 * 60 * 1000;
const RETRY_MAX_MS = 24 * 60 * 60 * 1000;
// Posts of an unfollowed feed are removed right away; this only tidies up after anything missed.
const KV_TTL_SECONDS = 30 * 24 * 60 * 60;
// The shared trigger interleaves curated refreshes at :00, :05, … with user refreshes at :02, :07, …
// Each invocation still refreshes one kind of feed so each job gets its own CPU budget.
export const FEED_REFRESH_CRON = '0,2,5,7,10,12,15,17,20,22,25,27,30,32,35,37,40,42,45,47,50,52,55,57 * * * *';
// Accept the previous user-feed schedule while Cloudflare propagates trigger updates.
export const USER_FEEDS_CRON = '2-59/5 * * * *';

export function isUserFeedSchedule(cron: string, scheduledTime: number): boolean {
  return cron === USER_FEEDS_CRON ||
    (cron === FEED_REFRESH_CRON && new Date(scheduledTime).getUTCMinutes() % 5 === 2);
}

export interface UserFeedEnv extends AuthEnv {
  FEEDS: KVNamespace;
  // Optional overrides of FEED_ADDS_PER_USER_DAY and FEED_ADDS_SITE_DAY.
  FEED_ADDS_PER_USER_DAY?: string;
  FEED_ADDS_SITE_DAY?: string;
}

// The daily limit on fetches is used up. Answered as 429 with the message.
class RateLimited extends Error {}

export interface UserFeed {
  title: string;
  items: StoredItem[];
}

type Fetcher = typeof fetch;
type UserFeedFetcher = (url: string) => Promise<UserFeed>;

// Only plain public https addresses: no credentials, custom ports, IP addresses or internal-looking names.
export function normalizeFeedUrl(raw: unknown): string {
  const check = checkFeedUrl(raw);
  if (!check.ok) throw new BadRequest(check.error);
  return check.url;
}

async function readCapped(res: Response): Promise<string> {
  const tooBig = () => new FeedError('The feed is too large', false);
  if (Number(res.headers.get('content-length')) > MAX_FEED_BYTES) throw tooBig();
  if (!res.body) return '';
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let out = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_FEED_BYTES) {
      await reader.cancel();
      throw tooBig();
    }
    out += decoder.decode(value, { stream: true });
  }
  return out + decoder.decode();
}

// Fetches and parses one user-supplied feed. Every redirect hop is checked again, because a public address can
// redirect to an internal one.
export async function fetchUserFeed(rawUrl: string, fetcher: Fetcher = fetch): Promise<UserFeed> {
  let url = normalizeFeedUrl(rawUrl);
  for (let hop = 0; ; hop++) {
    let res: Response;
    try {
      res = await fetcher(url, {
        redirect: 'manual',
        headers: {
          'user-agent': USER_AGENT,
          accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*',
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch (err) {
      throw new FeedError(err instanceof Error ? err.message : String(err), true);
    }
    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      if (hop >= MAX_REDIRECTS) throw new FeedError('Too many redirects', false);
      try {
        url = normalizeFeedUrl(new URL(location, url).href);
      } catch {
        throw new FeedError('The address redirects somewhere that is not allowed', false);
      }
      continue;
    }
    if (!res.ok) throw new FeedError(`HTTP ${res.status}`, res.status === 408 || res.status >= 500);
    let parsed;
    try {
      // Cut to the newest posts before parsing, as the curated sources are: parsing is CPU work, and a run only has a few
      // milliseconds of it. A 1 MB feed costs about eight times what its first 100 KB does, and a run that is killed for it
      // records nothing.
      parsed = parseFeedWithTitle(limitFeedText(await readCapped(res)), '');
    } catch (err) {
      throw err instanceof FeedError ? err : new FeedError('That is not an RSS or Atom feed', false);
    }
    if (!parsed.items.length) throw new FeedError('The feed has no usable posts', false);
    return {
      title: parsed.title.slice(0, 100),
      items: parsed.items
        .slice(0, ITEMS_PER_FEED)
        .map((i) => ({ source: '', title: i.title, link: i.link, date: i.date.toISOString(), summary: i.summary })),
    };
  }
}

export function isFeedDue(row: { last_fetched_at: number | null; fail_count: number }, now: number): boolean {
  if (row.last_fetched_at === null) return true;
  const wait = row.fail_count === 0 ? FRESH_MS : Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** row.fail_count);
  return now - row.last_fetched_at >= wait;
}

const kvKey = async (url: string) => `userfeed:${await sha256Hex(url)}`;
const message = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 200);

async function recordSuccess(env: UserFeedEnv, url: string, feed: UserFeed, now: number) {
  await env.FEEDS.put(await kvKey(url), JSON.stringify({ items: feed.items }), { expirationTtl: KV_TTL_SECONDS });
  await env
    .DB!.prepare(
      `INSERT INTO feeds (url, title, last_fetched_at, fail_count, error, item_count) VALUES (?, ?, ?, 0, NULL, ?)
       ON CONFLICT (url) DO UPDATE SET title = excluded.title, last_fetched_at = excluded.last_fetched_at,
         fail_count = 0, error = NULL, item_count = excluded.item_count`,
    )
    .bind(url, feed.title || null, now, feed.items.length)
    .run();
}

// The attempt was already counted when it was claimed (see refreshUserFeed): this only says why it failed.
async function recordFailure(env: UserFeedEnv, url: string, err: unknown, now: number) {
  await env.DB!.prepare('UPDATE feeds SET last_fetched_at = ?, error = ? WHERE url = ?').bind(now, message(err), url).run();
}

// Cron entry: refreshes the one most overdue feed that someone follows. Returns its URL, or null if none is due.
export async function refreshUserFeed(
  env: UserFeedEnv,
  fetcher: UserFeedFetcher = fetchUserFeed,
  now: number = Date.now(),
): Promise<string | null> {
  if (!env.DB) return null;
  const { results } = await env
    .DB.prepare(
      `SELECT url, last_fetched_at, fail_count FROM feeds f
       WHERE EXISTS (SELECT 1 FROM subscriptions s WHERE s.feed_url = f.url)
       ORDER BY COALESCE(last_fetched_at, 0) LIMIT 200`,
    )
    .all<{ url: string; last_fetched_at: number | null; fail_count: number }>();
  const due = results.find((r) => isFeedDue(r, now));
  if (!due) return null;
  // The attempt is written down before the feed is fetched, as a failure. A feed that runs the invocation out of CPU while it
  // is being parsed kills this run before anything below can record the result, and it would be the most overdue feed again on
  // the next run, and the next, with every other feed waiting behind it. Claimed up front it backs off like any failing feed;
  // a read that works (or fails in the ordinary way) replaces the note.
  await env.DB.prepare('UPDATE feeds SET last_fetched_at = ?, fail_count = fail_count + 1, error = ? WHERE url = ?').bind(now, CRASH_ERROR, due.url).run();
  try {
    await recordSuccess(env, due.url, await fetcher(due.url), now);
  } catch (err) {
    await recordFailure(env, due.url, err, now);
  }
  return due.url;
}

interface FeedRow {
  url: string;
  label: string | null;
  title: string | null;
  last_fetched_at: number | null;
  fail_count: number;
  error: string | null;
  item_count: number;
}

const cleanLabel = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const label = value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, MAX_LABEL_LENGTH);
  return label || null;
};

// The name a feed's posts show under: the user's label, else the feed's own title, else its host.
// Two feeds with the same name get a number so they stay distinguishable.
function displayNames(rows: FeedRow[]): string[] {
  const seen = new Map<string, number>();
  return rows.map((r) => {
    const base = r.label || r.title || new URL(r.url).hostname;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base} (${n})`;
  });
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  const text = await readTextUpTo(request, MAX_BODY_BYTES);
  if (text === null) throw new BadRequest('body too large');
  try {
    const body = JSON.parse(text);
    if (body && typeof body === 'object') return body as Record<string, unknown>;
  } catch {
    // falls through to the error below
  }
  throw new BadRequest('body must be JSON');
}

async function listFeeds(env: UserFeedEnv, userId: string): Promise<Response> {
  const { results: rows } = await env
    .DB!.prepare(
      `SELECT s.feed_url AS url, s.label AS label, f.title AS title, f.last_fetched_at AS last_fetched_at,
              f.fail_count AS fail_count, f.error AS error, f.item_count AS item_count
       FROM subscriptions s JOIN feeds f ON f.url = s.feed_url WHERE s.user_id = ? ORDER BY s.added_at, s.feed_url`,
    )
    .bind(userId)
    .all<FeedRow>();
  const names = displayNames(rows);
  const stored = await Promise.all(
    rows.map(async (r) => env.FEEDS.get<{ items: StoredItem[] }>(await kvKey(r.url), 'json')),
  );
  const items = rows
    .flatMap((_, i) => (stored[i]?.items ?? []).map((item) => ({ ...item, source: names[i] })))
    .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
    .slice(0, MAX_ITEMS_RETURNED);
  const feeds = rows.map((r, i) => ({
    url: r.url,
    source: names[i],
    label: r.label,
    ok: r.fail_count === 0,
    error: r.fail_count === 0 ? undefined : (r.error ?? 'Could not be fetched'),
    count: stored[i]?.items.length ?? 0,
    checkedAt: r.last_fetched_at,
  }));
  return json({ feeds, items, max: MAX_FEEDS });
}

async function addFeed(
  request: Request,
  env: UserFeedEnv,
  userId: string,
  fetcher: UserFeedFetcher,
  now: number,
): Promise<Response> {
  const body = await readBody(request);
  const url = normalizeFeedUrl(body.url);
  const label = cleanLabel(body.label);
  const db = env.DB!;
  const subscribed = await db
    .prepare('SELECT 1 AS x FROM subscriptions WHERE user_id = ? AND feed_url = ?')
    .bind(userId, url)
    .first();
  if (!subscribed) {
    const count = await db.prepare('SELECT COUNT(*) AS n FROM subscriptions WHERE user_id = ?').bind(userId).first<{ n: number }>();
    if ((count?.n ?? 0) >= MAX_FEEDS) throw new BadRequest(`You can follow at most ${MAX_FEEDS} feeds`);
  }
  // A feed someone already follows and that was fetched recently is reused instead of fetched again.
  const known = await db
    .prepare('SELECT last_fetched_at, fail_count FROM feeds WHERE url = ?')
    .bind(url)
    .first<{ last_fetched_at: number | null; fail_count: number }>();
  if (!known || known.fail_count > 0 || isFeedDue(known, now)) {
    // Counted whether or not the feed turns out to be readable: the fetch is what costs.
    const day = utcDay(now);
    const refused = await takeBoth(db, 'feed_usage', day, userId, {
      user: limitOf(env.FEED_ADDS_PER_USER_DAY, FEED_ADDS_PER_USER_DAY),
      site: limitOf(env.FEED_ADDS_SITE_DAY, FEED_ADDS_SITE_DAY),
    });
    if (refused === 'limit') throw new RateLimited('You have added too many new feeds today. Try again tomorrow.');
    if (refused) throw new RateLimited('New feeds cannot be added right now. Try again tomorrow.');
    await db.prepare('DELETE FROM feed_usage WHERE day < ?').bind(utcDay(now - 3 * 24 * 60 * 60 * 1000)).run();
    try {
      await recordSuccess(env, url, await fetcher(url), now);
    } catch (err) {
      if (!(err instanceof FeedError)) throw err;
      throw new BadRequest(`Could not read that feed: ${err.message}`);
    }
  }
  await db
    .prepare(
      `INSERT INTO subscriptions (user_id, feed_url, label, added_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (user_id, feed_url) DO UPDATE SET label = excluded.label`,
    )
    .bind(userId, url, label, now)
    .run();
  return json({ ok: true });
}

async function removeFeed(request: Request, env: UserFeedEnv, userId: string): Promise<Response> {
  const url = normalizeFeedUrl((await readBody(request)).url);
  const db = env.DB!;
  await db.prepare('DELETE FROM subscriptions WHERE user_id = ? AND feed_url = ?').bind(userId, url).run();
  // Nobody follows it any more: drop the shared fetch state and posts too.
  const left = await db.prepare('SELECT 1 AS x FROM subscriptions WHERE feed_url = ? LIMIT 1').bind(url).first();
  if (!left) {
    await db.prepare('DELETE FROM feeds WHERE url = ?').bind(url).run();
    await env.FEEDS.delete(await kvKey(url));
  }
  return json({ ok: true });
}

export async function handleFeeds(
  request: Request,
  env: UserFeedEnv,
  fetcher: UserFeedFetcher = fetchUserFeed,
  now: number = Date.now(),
): Promise<Response> {
  const method = request.method;
  if (method !== 'GET' && method !== 'POST' && method !== 'DELETE') {
    return json({ error: 'Method not allowed' }, 405, { allow: 'GET, POST, DELETE' });
  }
  if (method !== 'GET' && (!sameOrigin(request) || !(request.headers.get('content-type') ?? '').startsWith('application/json'))) {
    return json({ error: 'Not allowed' }, 403);
  }
  const user = await getSessionUser(request, env, now);
  if (!user) return json({ error: 'Sign in first' }, 401);
  try {
    if (method === 'GET') return await listFeeds(env, user.id);
    if (method === 'POST') return await addFeed(request, env, user.id, fetcher, now);
    return await removeFeed(request, env, user.id);
  } catch (err) {
    if (err instanceof BadRequest) return json({ error: err.message }, 400);
    if (err instanceof RateLimited) return json({ error: err.message }, 429);
    throw err;
  }
}
