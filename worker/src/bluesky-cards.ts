import { CARD_LINKS, CARD_TTL, matchesStory, storyQuery, type CardActivity } from '../../src/lib/bluesky.ts';
import { fetchBluesky, originals } from './bluesky.ts';
import { canonical, rank, trendWindow } from '../../src/lib/social.ts';
import { sha256Hex, json, readTextUpTo, sameOrigin } from './http.ts';
import type { Env } from './ingest.ts';

export const CARD_CRON = '* * * * *';
const HOUR = 3_600_000;
const MINUTE = 60_000;

type Event = [at: number, author: string, discussion: string];
type History = { sampled: number; since: number; events: string };

function observations(data: unknown, q: string, now: number) {
  const posts = originals(data, now);
  const events: Event[] = [];
  for (const { item, did } of posts) {
    if (!matchesStory(q, item.discussion)) continue;
    events.push([Date.parse(item.date), did, canonical(item.discussion.external?.url ?? item.link)]);
  }
  // A full page only establishes coverage back to its oldest usable event.
  const since = (data as { posts: unknown[] }).posts.length < 25 ? now - 24 * HOUR :
    Math.min(now, ...posts.map(({ item }) => Date.parse(item.date)));
  return { events, since };
}

function summarize(events: Event[], since: number, now: number): CardActivity {
  const accounts = new Set<string>(), discussions = new Set<string>();
  const recent = new Set<string>(), previous = new Set<string>();
  let latest = 0;
  for (const [at, author, discussion] of events) {
    accounts.add(author);
    discussions.add(discussion);
    latest = Math.max(at, latest);
    if (now - at < trendWindow) recent.add(author);
    else if (now - at < 2 * trendWindow) previous.add(author);
  }
  const covered = since <= now - 2 * trendWindow;
  const { score, trending } = rank(accounts.size, recent.size, previous.size, discussions.size, now - latest, covered);
  return { accounts: accounts.size, discussions: discussions.size, trending, sampledAt: now,
    recent: recent.size, previous: previous.size, covered, score };
}

export function activity(data: unknown, q: string, now: number): CardActivity {
  const { events, since } = observations(data, q, now);
  return summarize(events, since, now);
}

// Hash identifiers per query. Keep only two windows of history, and only
// use it to extend a capped page where consecutive samples overlap.
async function accumulate(db: D1Database, data: unknown, q: string, now: number) {
  const { events, since } = observations(data, q, now);
  const hash = async (value: string) => (await sha256Hex(q + '\n' + value)).slice(0, 24);
  const current = await Promise.all(events.map(async ([at, a, d]): Promise<Event> =>
    [at, await hash(a), await hash(d)]));
  const history = await db.prepare('SELECT sampled,since,events FROM bluesky_history WHERE q=?1').bind(q).first<History>();
  const overlap = history && since <= history.sampled;
  const start = overlap ? Math.min(history.since, since) : since;
  const prior: Event[] = overlap ? JSON.parse(history.events) : [];
  const merged = [...current, ...prior.filter(([at]) => at < since && at > now - 2 * trendWindow)];
  const retained = merged.filter(([at]) => at > now - 2 * trendWindow).slice(0, 500);
  const boundary = retained.length === 500 ? Math.max(start, retained[499][0]) : start;
  await db.prepare('INSERT OR REPLACE INTO bluesky_history(q,sampled,since,events) VALUES(?1,?2,?3,?4)')
    .bind(q, now, boundary, JSON.stringify(retained)).run();
  return summarize(merged, start, now);
}

// This disposable cache also works on Workers Builds deployments that skip migrations.
const ready = new WeakSet<D1Database>();
async function init(db: D1Database) {
  if (ready.has(db)) return;
  await db.prepare(`CREATE TABLE IF NOT EXISTS bluesky_cards (
    q TEXT PRIMARY KEY, seen INTEGER NOT NULL, due INTEGER NOT NULL, result TEXT
  )`).run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS bluesky_history (
    q TEXT PRIMARY KEY, sampled INTEGER NOT NULL, since INTEGER NOT NULL, events TEXT NOT NULL
  )`).run();
  ready.add(db);
}

type Lookup = (q: string, now: number) => Promise<Response>;

async function sample(db: D1Database, q: string, now: number, lookup: Lookup) {
  // Claim atomically so concurrent readers and the scheduled run share a lookup.
  const claim = await db.prepare('UPDATE bluesky_cards SET due=?1 WHERE q=?2 AND due<=?3 RETURNING q')
    .bind(now + MINUTE, q, now).first();
  if (!claim) return null;
  try {
    const response = await lookup(q, now);
    if (!response.ok) return null;
    const result = await accumulate(db, await response.json(), q, now);
    await db.prepare('UPDATE bluesky_cards SET result=?1, due=?2 WHERE q=?3 AND due=?4')
      .bind(JSON.stringify(result), now + CARD_TTL, q, now + MINUTE).run();
    return result;
  } catch {
    return null;
  }
}

export async function refreshCards(db: D1Database, now = Date.now(), lookup: Lookup = fetchBluesky) {
  await init(db);
  await db.prepare('DELETE FROM bluesky_cards WHERE seen < ?1').bind(now - HOUR).run();
  await db.prepare('DELETE FROM bluesky_history WHERE sampled < ?1').bind(now - 2 * trendWindow).run();
  const { results } = await db.prepare('SELECT q FROM bluesky_cards WHERE due<=?1 ORDER BY due LIMIT 2')
    .bind(now).all<{ q: string }>();
  await Promise.all(results.map(({ q }) => sample(db, q, now, lookup)));
}

// Only known public articles can supply terms. The first link identifies the
// article whose first 14 words form the card title (see stories.ts).
export async function serveCard(request: Request, env: Pick<Env, 'DB' | 'BLUESKY_LIMIT'>,
  now = Date.now(), lookup: Lookup = fetchBluesky): Promise<Response> {
  if (request.method !== 'POST') return json(null, 405, { allow: 'POST' });
  if (!sameOrigin(request)) return json(null, 403);
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') return json(null, 415);
  const db = env.DB;
  if (!db || !env.BLUESKY_LIMIT) return json(null, 503);
  const raw = await readTextUpTo(request, 16384);
  if (!raw) return json(null, 400);
  let links: unknown;
  try { links = JSON.parse(raw).links; } catch { return json(null, 400); }
  if (!Array.isArray(links) || links.length < 2 || links.length > CARD_LINKS ||
      links.some((l) => typeof l !== 'string' || l.length > 2048)) return json(null, 400);
  const key = 'cards:' + (request.headers.get('CF-Connecting-IP') ?? 'local');
  if (!(await env.BLUESKY_LIMIT.limit({ key })).success) return json(null, 429);
  const { results } = await db.prepare(`SELECT title, outlet, lane FROM json_each(?1) AS j
    JOIN news_posts AS n ON n.link=j.value WHERE n.date>=?2 ORDER BY j.key`)
    .bind(JSON.stringify(links), new Date(now - 49 * HOUR).toISOString())
    .all<{ title: string; outlet: string; lane: string }>();
  if (results.length !== links.length || new Set(results.map((p) => p.outlet)).size < 2 ||
      new Set(results.map((p) => p.lane)).size !== 1) return json(null, 400);
  const q = storyQuery(results[0].title.split(/\s+/).slice(0, 14).join(' '), results.map((p) => p.title));
  if (!q) return json(null);
  await init(db);
  await db.prepare(`INSERT INTO bluesky_cards(q,seen,due) VALUES(?1,?2,0)
    ON CONFLICT(q) DO UPDATE SET seen=excluded.seen WHERE seen < ?3`).bind(q, now, now - CARD_TTL).run();
  const row = await db.prepare('SELECT result, due FROM bluesky_cards WHERE q=?1').bind(q)
    .first<{ result: string | null; due: number }>();
  const cached: CardActivity | null = row?.result ? JSON.parse(row.result) : null;
  if (cached && now - cached.sampledAt < CARD_TTL) return json(cached);
  const fresh = await sample(db, q, now, lookup);
  return json(fresh ?? (cached && now - cached.sampledAt < 2 * CARD_TTL ? cached : null));
}
