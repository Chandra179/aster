import type { SocialPost } from '../../../src/lib/social/bluesky.ts';
import { config, trendWindow, windowMs } from '../../../src/lib/social/social.ts';

export interface Cluster {
  id: string;
  seed: string;
  headline: string;
  regions: string;
  words: string;
  vector: string | null;
  latest: number;
}

export interface DiscoveryPost {
  link: string;
  topic: string;
  at: number;
  did: string;
  fingerprint: string;
  destination: string | null;
  item: SocialPost;
}

// Mirror migration 0018 on Workers Builds installations without a migration step.
const ready = new WeakSet<D1Database>();
export async function initDiscovery(db: D1Database) {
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

export async function pruneDiscovery(db: D1Database, cutoff: number): Promise<void> {
  await db.batch(['social_posts', 'social_samples', 'social_topics'].map((table) =>
    db.prepare('DELETE FROM ' + table + ' WHERE ' + (table === 'social_topics' ? 'latest' : 'at') + '<?1').bind(cutoff)));
}

export async function knownLinks(db: D1Database, links: string[]): Promise<Set<string>> {
  return new Set((await db.prepare('SELECT link FROM social_posts WHERE link IN (SELECT value FROM json_each(?1))')
    .bind(JSON.stringify(links)).all<{ link: string }>()).results.map((r) => r.link));
}

export async function findDestinations(db: D1Database, since: number, destinations: (string | null)[]): Promise<Map<string, string>> {
  return new Map((await db.prepare('SELECT destination,topic FROM social_posts WHERE at>=?1 AND destination IN (SELECT value FROM json_each(?2))')
    .bind(since, JSON.stringify(destinations.filter(Boolean))).all<{ destination: string; topic: string }>()).results.map((r) => [r.destination, r.topic]));
}

export async function loadClusters(db: D1Database, since: number, seed: string, linkedTopics: string[]): Promise<Cluster[]> {
  // Include the previous rounds of this seed even on busy days when other seeds
  // fill the recent list before this query runs again.
  return (await db.prepare(`SELECT * FROM social_topics WHERE id IN (
    SELECT id FROM (SELECT id FROM social_topics WHERE latest>=?1 AND seed=?2 ORDER BY latest DESC LIMIT 72)
    UNION SELECT id FROM (SELECT id FROM social_topics WHERE latest>=?1 ORDER BY latest DESC LIMIT 32)
    UNION SELECT value FROM json_each(?3)
  ) ORDER BY latest DESC`).bind(since, seed, JSON.stringify(linkedTopics))
    .all<Cluster>()).results;
}

export async function saveSample(
  db: D1Database,
  sample: { seed: string; at: number; complete: boolean },
  clusters: Iterable<Cluster>,
  rows: DiscoveryPost[],
): Promise<void> {
  const writes = [db.prepare('INSERT OR REPLACE INTO social_samples(seed,at,complete) VALUES(?1,?2,?3)')
    .bind(sample.seed, sample.at, Number(sample.complete))];
  if (rows.length) {
    writes.push(db.prepare(`INSERT OR REPLACE INTO social_topics(id,seed,headline,regions,words,vector,latest)
      SELECT value->>'id',value->>'seed',value->>'headline',value->>'regions',value->>'words',value->>'vector',value->>'latest' FROM json_each(?1)`)
      .bind(JSON.stringify([...clusters])));
    for (let i = 0; i < rows.length; i += 5) writes.push(db.prepare(`INSERT OR IGNORE INTO social_posts(link,topic,at,did,fingerprint,destination,item)
      SELECT value->>'link',value->>'topic',value->>'at',value->>'did',value->>'fingerprint',value->>'destination',value->'item' FROM json_each(?1)`)
      .bind(JSON.stringify(rows.slice(i, i + 5))));
  }
  await db.batch(writes);
}

export async function topicActivity(db: D1Database, now: number) {
  return (await db.prepare(`WITH activity AS (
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
    .all<Cluster & { accounts: number; diversity: number; discussions: number; recent: number; previous: number; gaps: number; priorSamples: number; recentSamples: number; urls: string }>()).results;
}

export async function discussionRows(db: D1Database, id: string, now: number) {
  return (await db.prepare(`SELECT item,did,fingerprint,destination FROM social_posts
    WHERE topic=?1 AND at>?2 ORDER BY at DESC LIMIT 100`).bind(id, now - windowMs)
    .all<{ item: string; did: string; fingerprint: string; destination: string | null }>()).results;
}

export async function hasTopic(db: D1Database, id: string, now: number): Promise<boolean> {
  return !!(await db.prepare(`SELECT topic FROM social_posts WHERE topic=?1 AND at>?2 GROUP BY topic
    HAVING COUNT(DISTINCT did)>=?3 AND COUNT(DISTINCT fingerprint)>=2`).bind(id, now - windowMs, config.minimumAccounts).first());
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
