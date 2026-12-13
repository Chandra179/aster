import { canonical, classify, config, hour, rank, regions, related, similar, terms, tokens, trendWindow, ttl, windowMs, type Topic } from '../../src/lib/social.ts';
import { normalizeSearch, type SocialPost } from '../../src/lib/bluesky.ts';
import { decodeVector, encodeVector } from '../../src/lib/stories.ts';
import { aiOn, embed, estimateTokens, modelOf } from './ai-classify.ts';
import { fetchBluesky, originals } from './bluesky.ts';
import { readOnlyMethod, sha256Hex } from './http.ts';
import { viaEdge } from './edge.ts';
import type { Env } from './ingest.ts';

export const DISCOVERY_CRON = '1-59/2 * * * *';
const interval = 120000;
const seeds = [...new Set(regions.flatMap((r) => r.queries).map(normalizeSearch).filter((q): q is string => !!q))];
interface Cluster { id: string; seed: string; headline: string; regions: string; words: string; vector: string | null; latest: number }

// Mirror migration 0018 on Workers Builds installations without a migration step.
const ready = new WeakSet<D1Database>();
async function init(db: D1Database) {
  if (ready.has(db)) return;
  const schema = `
CREATE TABLE IF NOT EXISTS social_posts (
  link TEXT PRIMARY KEY, topic TEXT NOT NULL, at INTEGER NOT NULL, did TEXT NOT NULL,
  fingerprint TEXT NOT NULL, destination TEXT, item TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS social_topic ON social_posts(topic, at);
CREATE INDEX IF NOT EXISTS social_date ON social_posts(at);
CREATE TABLE IF NOT EXISTS social_topics (
  id TEXT PRIMARY KEY, seed TEXT NOT NULL, headline TEXT NOT NULL, regions TEXT NOT NULL, words TEXT NOT NULL,
  vector TEXT, latest INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS social_samples (
  seed TEXT NOT NULL, at INTEGER NOT NULL, complete INTEGER NOT NULL, PRIMARY KEY(seed,at)
);
CREATE INDEX IF NOT EXISTS social_latest ON social_topics(latest);
CREATE INDEX IF NOT EXISTS social_seed ON social_topics(seed, latest);
CREATE INDEX IF NOT EXISTS social_destination ON social_posts(destination, at);
CREATE INDEX IF NOT EXISTS social_sample_date ON social_samples(at);
`;
  await db.batch(schema.split(';').filter((sql) => sql.trim()).map((sql) => db.prepare(sql)));
  ready.add(db);
}

export function copied(a: string, b: string) {
  if (a === b) return true;
  const x = a.split(' '), y = b.split(' ');
  if (Math.min(x.length, y.length) < 20) return false;
  const shingles = (words: string[]) => new Set(words.slice(4).map((_, i) => words.slice(i, i + 5).join(' ')));
  const left = shingles(x), right = shingles(y);
  let overlap = 0;
  for (const word of left) if (right.has(word)) overlap++;
  return overlap / (left.size + right.size - overlap) >= 0.9;
}

async function vectors(env: Env, texts: string[], now: number) {
  if (!aiOn(env) || !texts.length) return [];
  const cost = estimateTokens(texts);
  if (cost > config.dailyEmbeddingTokens) return [];
  try {
    const allowed = await env.DB!.prepare(`INSERT INTO ai_usage(day,kind,tokens) VALUES(?1,'social',?2)
      ON CONFLICT(day,kind) DO UPDATE SET tokens=tokens+?2 WHERE tokens+?2<=?3 RETURNING tokens`)
      .bind(new Date(now).toISOString().slice(0, 10), cost, config.dailyEmbeddingTokens).first();
    return allowed ? (await embed(env, texts)).map(encodeVector) : [];
  } catch { return []; }
}
export async function collect(env: Env, now: number, lookup = fetchBluesky) {
  const db = env.DB;
  if (!db || !seeds.length) return;
  await init(db);
  const slot = Math.floor(now / interval);
  const seed = seeds[slot % seeds.length];
  const cutoff = now - 24 * hour;
  await db.batch(['social_posts', 'social_samples', 'social_topics'].map((table) =>
    db.prepare('DELETE FROM ' + table + ' WHERE ' + (table === 'social_topics' ? 'latest' : 'at') + '<?1').bind(cutoff)));
  const response = await lookup(seed, now);
  if (!response.ok) throw new Error('Bluesky discovery HTTP ' + response.status);
  const data = await response.json() as { posts: unknown[] };
  const candidates = originals(data, now).filter(({ item }) => Date.parse(item.date) >= now - windowMs);
  const known = new Set((await db.prepare('SELECT link FROM social_posts WHERE link IN (SELECT value FROM json_each(?1))')
    .bind(JSON.stringify(candidates.map(({ item }) => item.link))).all<{ link: string }>()).results.map((r) => r.link));
  const fresh = candidates.flatMap(({ item, did, langs }) => {
    if (known.has(item.link)) return [];
    const d = item.discussion;
    const headline = (d.external?.title || d.text).replace(/^(?:breaking news|breaking|terkini|update)\s*[:|–-]\s*/i, '').trim();
    const words = terms(headline);
    const ids = classify(headline + ' ' + d.text, langs);
    if (!ids.length || words.length < 2) return [];
    return [{ item, did, headline, words, ids, at: Date.parse(item.date), destination: d.external ? canonical(d.external.url) : null,
      fingerprint: tokens(d.text || headline).join(' '), eligible: langs.some((l) => config.embeddingLanguages.includes(l)) }];
  });
  const texts = [...new Set(fresh.filter((p) => p.eligible).map((p) => p.headline))].slice(0, 4);
  const encoded = await vectors(env, texts, now);
  const destinations = new Map((await db.prepare('SELECT destination,topic FROM social_posts WHERE at>=?1 AND destination IN (SELECT value FROM json_each(?2))')
    .bind(now - windowMs, JSON.stringify(fresh.map((p) => p.destination).filter(Boolean))).all<{ destination: string; topic: string }>()).results.map((r) => [r.destination, r.topic]));
  // Include the previous rounds of this seed even on busy days when other seeds
  // fill the recent list before this query runs again.
  const clusters = (await db.prepare(`SELECT * FROM social_topics WHERE id IN (
    SELECT id FROM (SELECT id FROM social_topics WHERE latest>=?1 AND seed=?2 ORDER BY latest DESC LIMIT 72)
    UNION SELECT id FROM (SELECT id FROM social_topics WHERE latest>=?1 ORDER BY latest DESC LIMIT 32)
    UNION SELECT value FROM json_each(?3)
  ) ORDER BY latest DESC`).bind(now - windowMs, seed, JSON.stringify([...destinations.values()]))
    .all<Cluster>()).results.map((c) => ({ ...c, keys: c.words.split(' ') }));
  const changed = new Map<string, Cluster>();
  const rows: { link: string; topic: string; at: number; did: string; fingerprint: string; destination: string | null; item: SocialPost }[] = [];
  for (const p of fresh) {
    const vector = encoded[texts.indexOf(p.headline)] ?? null;
    const linked = p.destination && destinations.get(p.destination);
    let c = clusters.find((t) => t.id === linked) ?? clusters.find((t) => related(t.keys, p.words)) ??
      (vector ? clusters.find((t) => t.vector && related(t.keys, p.words, true) &&
        similar(decodeVector(t.vector), decodeVector(vector))) : undefined);
    if (!c) {
      c = { id: (await sha256Hex(p.item.link)).slice(0, 24), seed, headline: p.headline, regions: '', words: p.words.join(' '),
        keys: p.words, vector, latest: p.at };
      clusters.unshift(c);
    }
    c.vector ??= vector;
    c.latest = Math.max(c.latest, p.at);
    c.regions = [...new Set([...c.regions.split(','), ...p.ids].filter(Boolean))].join(',');
    changed.set(c.id, c);
    if (p.destination) destinations.set(p.destination, c.id);
    const fingerprint = tokens(c.headline).join(' ');
    const copy = rows.find((r) => r.topic === c.id && copied(r.fingerprint, p.fingerprint));
    rows.push({ link: p.item.link, topic: c.id, at: p.at, did: p.did, fingerprint: copied(fingerprint, p.fingerprint) ? fingerprint : copy?.fingerprint ?? p.fingerprint,
      destination: p.destination, item: p.item });
  }
  const writes = [db.prepare('INSERT OR REPLACE INTO social_samples(seed,at,complete) VALUES(?1,?2,?3)')
    .bind(seed, slot * interval, Number(data.posts.length < 25 || candidates.some(({ item }) => Date.parse(item.date) <= now - seeds.length * interval)))];
  if (rows.length) {
    writes.push(db.prepare(`INSERT OR REPLACE INTO social_topics(id,seed,headline,regions,words,vector,latest)
      SELECT value->>'id',value->>'seed',value->>'headline',value->>'regions',value->>'words',value->>'vector',value->>'latest' FROM json_each(?1)`)
      .bind(JSON.stringify([...changed.values()])));
    for (let i = 0; i < rows.length; i += 5) writes.push(db.prepare(`INSERT OR IGNORE INTO social_posts(link,topic,at,did,fingerprint,destination,item)
      SELECT value->>'link',value->>'topic',value->>'at',value->>'did',value->>'fingerprint',value->>'destination',value->'item' FROM json_each(?1)`)
      .bind(JSON.stringify(rows.slice(i, i + 5))));
  }
  await db.batch(writes);
}

export async function topics(db: D1Database, now: number): Promise<Topic[]> {
  const { results } = await db.prepare(`WITH activity AS (
    SELECT topic, COUNT(DISTINCT did) accounts, COUNT(DISTINCT fingerprint) diversity,
      COUNT(DISTINCT COALESCE(destination, fingerprint)) discussions,
      COUNT(DISTINCT CASE WHEN at>?2 THEN did END) recent,
      COUNT(DISTINCT CASE WHEN at>?3 AND at<=?2 THEN did END) previous
    FROM social_posts WHERE at>?1 GROUP BY topic
    HAVING COUNT(DISTINCT did)>=?4 AND COUNT(DISTINCT fingerprint)>=2
  )
  SELECT id,headline,regions,vector,latest,accounts,diversity,discussions,recent,previous,
    (SELECT COUNT(*) FROM social_samples WHERE seed=t.seed AND at>?3 AND at<=?2) priorSamples,
    (SELECT COUNT(*) FROM social_samples WHERE seed=t.seed AND at>?2) recentSamples,
    (SELECT COUNT(*) FROM social_samples WHERE seed=t.seed AND at>?3 AND complete=0) gaps,
    (SELECT json_group_array(destination) FROM (SELECT DISTINCT destination FROM social_posts
      WHERE topic=t.id AND at>?1 AND destination IS NOT NULL LIMIT 12)) urls
    FROM activity JOIN social_topics t ON t.id=activity.topic ORDER BY latest DESC LIMIT 80`)
    .bind(now - windowMs, now - trendWindow, now - 2 * trendWindow, config.minimumAccounts)
    .all<Cluster & { accounts: number; diversity: number; discussions: number; recent: number; previous: number; gaps: number; priorSamples: number; recentSamples: number; urls: string }>();
  return results.map((r) => ({
    id: r.id, headline: r.headline, vector: r.vector ?? undefined, latest: r.latest, regions: r.regions.split(','), links: JSON.parse(r.urls) as string[],
    accounts: r.accounts, discussions: r.discussions,
    ...rank(r.accounts, r.recent, r.previous, r.diversity, now - r.latest,
      !r.gaps && Math.min(r.priorSamples, r.recentSamples) >= Math.max(1, Math.floor(trendWindow / (interval * seeds.length)))),
  })).sort((a, b) => b.score - a.score);
}

export async function discussions(db: D1Database, id: string, now: number) {
  const { results } = await db.prepare(`SELECT item,did,fingerprint,destination FROM social_posts
    WHERE topic=?1 AND at>?2 ORDER BY at DESC LIMIT 100`).bind(id, now - windowMs)
    .all<{ item: string; did: string; fingerprint: string; destination: string | null }>();
  const grouped = new Map<string, { item: SocialPost; authors: Set<string> }>();
  for (const row of results) {
    const key = row.destination ?? row.fingerprint;
    const item = JSON.parse(row.item) as SocialPost;
    const match = grouped.get(key);
    if (!match) grouped.set(key, { item, authors: new Set([row.did]) });
    else {
      match.authors.add(row.did);
      match.item.discussion.accounts = match.authors.size;
      match.item.discussion.posts.push(...item.discussion.posts);
    }
  }
  return [...grouped.values()].map((g) => g.item);
}

// One recent representative per topic, including topics below the Top Stories
// threshold. Limit each seed separately so a busy news cycle cannot crowd out tech.
export async function recentFeed(db: D1Database, now: number) {
  const { results } = await db.prepare(`WITH recent AS (
    SELECT p.link,p.at,t.seed,t.regions,
      ROW_NUMBER() OVER (PARTITION BY p.topic ORDER BY p.at DESC,p.link) AS position
    FROM social_posts p JOIN social_topics t ON t.id=p.topic WHERE p.at>?1
  ), sample AS (
    SELECT *, ROW_NUMBER() OVER (PARTITION BY seed ORDER BY at DESC,link) AS slot
    FROM recent WHERE position=1
  )
  SELECT p.item,s.seed,s.regions FROM sample s JOIN social_posts p ON p.link=s.link
  WHERE s.slot<=8 ORDER BY s.at DESC,s.link LIMIT 100`).bind(now - windowMs)
    .all<{ item: string; seed: string; regions: string }>();
  return results.map(({ item, seed, regions }) => ({
    item: JSON.parse(item) as SocialPost, seed, regions: regions.split(','),
  }));
}

// Fill gaps during a cold start or a missed cron. Only fixed, configured
// phrases can reach AppView. Keep these samples out of the ranking tables.
export async function fillFeed(posts: Awaited<ReturnType<typeof recentFeed>>, now: number, lookup = fetchBluesky) {
  const missing = ['technology', 'climate', 'Indonesia', 'breaking news'].filter((seed) =>
    seeds.includes(seed) && !posts.some((p) => p.seed === seed));
  const groups = await Promise.all(missing.map(async (seed) => {
    try {
      const response = await lookup(seed, now);
      if (!response.ok) return [];
      return originals(await response.json(), now).flatMap(({ item, langs }) => {
        const text = (item.discussion.external?.title ?? '') + ' ' + item.discussion.text;
        const ids = classify(text, langs);
        if (!ids.length || Date.parse(item.date) <= now - windowMs || terms(text).length < 2) return [];
        return [{ item, seed, regions: ids }];
      }).slice(0, 8);
    } catch { return []; }
  }));
  const seen = new Set<string>();
  return [...posts, ...groups.flat()].filter(({ item }) => {
    const key = item.discussion.external ? canonical(item.discussion.external.url) : tokens(item.discussion.text).join(' ');
    if (seen.has(item.link) || seen.has(key)) return false;
    seen.add(item.link);
    seen.add(key);
    return true;
  });
}

export async function serveSocial(request: Request, env: Env, ctx: ExecutionContext) {
  const refused = readOnlyMethod(request);
  if (refused) return refused;
  const path = new URL(request.url).pathname;
  const feed = path === '/api/social/feed';
  const id = /^\/api\/social\/stories\/([a-f0-9]{24})$/.exec(path)?.[1];
  if (!id && !feed && path !== '/api/social/stories' && path !== '/api/social/regions') return new Response(null, { status: 404 });
  const db = env.DB;
  if (!db) return new Response(null, { status: 503 });
  return (await viaEdge(request, ctx, undefined, async () => {
    await init(db);
    const now = Date.now();
    if (id && !await db.prepare(`SELECT topic FROM social_posts WHERE topic=?1 AND at>?2 GROUP BY topic
        HAVING COUNT(DISTINCT did)>=?3 AND COUNT(DISTINCT fingerprint)>=2`).bind(id, now - windowMs, config.minimumAccounts).first()) {
      return new Response(null, { status: 404 });
    }
    if (feed) {
      const stored = await recentFeed(db, now);
      const posts = env.BLUESKY_LIMIT ? await fillFeed(stored, now) : stored;
      return Response.json({ posts }, { headers: { 'cache-control': 'public, max-age=' + ttl / 1000 } });
    }
    const body = id ? { items: await discussions(db, id, now) } :
      path.endsWith('/regions') ? { regions: regions.map(({ id, label }) => ({ id, label })), defaults: config.defaultRegions } :
      { stories: await topics(db, now), model: modelOf(env), sampledAt: now };
    return Response.json(body, { headers: { 'cache-control': 'public, max-age=' + ttl / 1000 } });
  }, feed ? String(Math.floor(Date.now() / ttl)) : undefined))!;
}
