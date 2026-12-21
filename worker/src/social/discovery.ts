import { canonical, classify, config, hour, rank, regions, related, similar, terms, tokens, trendWindow, ttl, windowMs, type Topic } from '../../../src/lib/social/social.ts';
import { normalizeSearch, type SocialPost } from '../../../src/lib/social/bluesky.ts';
import { decodeVector, encodeVector } from '../../../src/lib/news/stories.ts';
import { aiOn, embed, estimateTokens, modelOf } from '../ai/ai-classify.ts';
import { fetchBluesky, originals } from './bluesky.ts';
import { readOnlyMethod, sha256Hex } from '../platform/http.ts';
import { viaEdge } from '../platform/edge.ts';
import type { Env } from '../env.ts';
import {
  discussionRows, findDestinations, hasTopic, initDiscovery, knownLinks, loadClusters, pruneDiscovery,
  recentFeed, saveSample, topicActivity, type Cluster, type DiscoveryPost,
} from './discovery-store.ts';

const interval = 120000;
const seeds = [...new Set(regions.flatMap((r) => r.queries).map(normalizeSearch).filter((q): q is string => !!q))];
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
  await initDiscovery(db);
  const slot = Math.floor(now / interval);
  const seed = seeds[slot % seeds.length];
  await pruneDiscovery(db, now - 24 * hour);
  const response = await lookup(seed, now);
  if (!response.ok) throw new Error('Bluesky discovery HTTP ' + response.status);
  const data = await response.json() as { posts: unknown[] };
  const candidates = originals(data, now).filter(({ item }) => Date.parse(item.date) >= now - windowMs);
  const known = await knownLinks(db, candidates.map(({ item }) => item.link));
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
  const destinations = await findDestinations(db, now - windowMs, fresh.map((p) => p.destination));
  const clusters = (await loadClusters(db, now - windowMs, seed, [...destinations.values()]))
    .map((c) => ({ ...c, keys: c.words.split(' ') }));
  const changed = new Map<string, Cluster>();
  const rows: DiscoveryPost[] = [];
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
  const complete = data.posts.length < 25 || candidates.some(({ item }) => Date.parse(item.date) <= now - seeds.length * interval);
  await saveSample(db, { seed, at: slot * interval, complete }, changed.values(), rows);
}

export async function topics(db: D1Database, now: number): Promise<Topic[]> {
  const results = await topicActivity(db, now);
  return results.map((r) => ({
    id: r.id, headline: r.headline, vector: r.vector ?? undefined, latest: r.latest, regions: r.regions.split(','), links: JSON.parse(r.urls) as string[],
    accounts: r.accounts, discussions: r.discussions,
    ...rank(r.accounts, r.recent, r.previous, r.diversity, now - r.latest,
      !r.gaps && Math.min(r.priorSamples, r.recentSamples) >= Math.max(1, Math.floor(trendWindow / (interval * seeds.length)))),
  })).sort((a, b) => b.score - a.score);
}

export async function discussions(db: D1Database, id: string, now: number) {
  const results = await discussionRows(db, id, now);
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
    await initDiscovery(db);
    const now = Date.now();
    if (id && !await hasTopic(db, id, now)) {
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
