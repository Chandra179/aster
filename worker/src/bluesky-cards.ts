import { CARD_LINKS, CARD_TTL, matchesStory, storyQuery, type CardActivity } from '../../src/lib/bluesky.ts';
import { fetchBluesky, originals } from './bluesky.ts';
import { json, readTextUpTo, sameOrigin } from './http.ts';
import type { Env } from './ingest.ts';

export const CARD_CRON = '* * * * *';
const HOUR = 3_600_000;
const MINUTE = 60_000;

// Compare distinct authors in adjacent hours. Never infer a spike from a full
// result page that cuts off the comparison hour. No account IDs are stored.
export function activity(data: unknown, q: string, now: number): CardActivity {
  const posts = originals(data, now);
  const accounts = new Set<string>(), discussions = new Set<string>();
  const recent = new Set<string>(), previous = new Set<string>();
  for (const { item, did } of posts) {
    if (!matchesStory(q, item.discussion)) continue;
    accounts.add(did);
    discussions.add(item.discussion.external?.url ?? item.link);
    const age = now - Date.parse(item.date);
    if (age < HOUR) recent.add(did);
    else if (age < 2 * HOUR) previous.add(did);
  }
  const complete = (data as { posts: unknown[] }).posts.length < 25 ||
    posts.some(({ item }) => Date.parse(item.date) <= now - 2 * HOUR);
  const trending = complete && recent.size >= 5 && recent.size >= 2 * previous.size;
  return { accounts: accounts.size, discussions: discussions.size, trending, sampledAt: now };
}

// This disposable cache also works on Workers Builds deployments that skip migrations.
const ready = new WeakSet<D1Database>();
async function init(db: D1Database) {
  if (ready.has(db)) return;
  await db.prepare(`CREATE TABLE IF NOT EXISTS bluesky_cards (
    q TEXT PRIMARY KEY, seen INTEGER NOT NULL, due INTEGER NOT NULL, result TEXT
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
    const result = activity(await response.json(), q, now);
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
