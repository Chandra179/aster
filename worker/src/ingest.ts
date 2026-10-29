import type { CategoryBy } from '../../src/lib/categories.ts';
import { fetchFeed, feedKey, FeedError, type FeedItem, type Source } from '../../src/lib/feeds.ts';
import { DAILY_TOKEN_CAP, type AiClassifier } from './ai-classify.ts';

export const KEY = 'aggregate';
export const READS_KEY = 'reads-json';
// The newest posts and the whole sources list, small enough to arrive fast so the page can draw before the full list does.
export const HEAD_KEY = 'reads-head';
export const HEAD_ITEMS = 100;
// Written before a source is read. A run that runs out of CPU time dies without recording anything, so the next
// run finds this note, sees the source was never recorded, and puts it to the back of the line instead of
// picking the same source again forever.
export const ATTEMPT_KEY = 'ingest-attempt';
export const CRASH_ERROR = 'Could not be read in time. The feed may be too large.';
// One source per run keeps each scheduled invocation inside the free plan's 10 ms CPU limit.
// A 125 KB feed parses in about 5 ms in Node, so two per run is too close to the limit.
export const SOURCES_PER_RUN = 1;
// Posts kept across all sources, newest first. Older ones are dropped, which also bounds the stored
// JSON that every run has to parse inside the free plan's 10 ms CPU limit.
export const MAX_ITEMS_PER_SOURCE = 100;
export const MAX_TOTAL_ITEMS = 1000;
// /reads.xml is for feed readers, which only need the latest posts.
export const RSS_ITEMS = 50;
// Bump when fetching or parsing changes (caps, summary length): cached sources from an older version
// are fetched again instead of waiting out the cache time.
export const CACHE_VERSION = 5;
// A source that fetched fine, or failed for good (404, 406, bad body), is cached for 6 hours;
// one that failed for a transient reason is tried again after 15 minutes.
export const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
export const RETRY_AFTER_MS = 15 * 60 * 1000;

export interface Env {
  FEEDS: KVNamespace;
  ASSETS: Fetcher;
  SITE_URL: string;
  // Sign-in is optional: it stays off until these are configured.
  DB?: D1Database;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  // Optional AI stage for posts the word rules cannot place: the Workers AI binding, and "on" to enable it.
  AI?: Ai;
  AI_CLASSIFY?: string;
  AI_MODEL?: string;
}

export interface StoredItem {
  source: string;
  title: string;
  link: string;
  date: string;
  summary: string;
  categories?: string[];
  by?: CategoryBy;
  // Posts stored before a post could have several topics carry this one instead.
  category?: string;
}

interface SourceState {
  feedUrl?: string;
  version?: number;
  // Items the feed itself listed on the last good fetch (before merging with the archive).
  fetched?: number;
  ok: boolean;
  error?: string;
  // The failure cannot be fixed by retrying, so it waits out the full cache time.
  permanent?: boolean;
  checkedAt: string | null;
  items: StoredItem[];
}

// What is kept in KV under `aggregate`. The finished list is stored under its own keys (READS_KEY, HEAD_KEY), so a run
// parses and writes each post once here instead of twice, which keeps it inside the free plan's 10 ms CPU limit.
export interface StoredAggregate {
  sources: Record<string, SourceState>;
  // Estimated tokens sent to the AI stage today, to stay under the free daily allowance.
  aiUsage?: { day: string; tokens: number };
}

export type Reads = {
  items: StoredItem[];
  sources: { source: string; ok: boolean; error?: string; checkedAt: string | null; count: number; fetched?: number }[];
};

// What a run returns: the stored part plus the list and feed built from it.
export interface StoredState extends StoredAggregate {
  rss: string;
  reads: Reads;
}

const NOT_FETCHED: SourceState = { ok: false, error: 'Not fetched yet', checkedAt: null, items: [] };

// The list the page shows, newest first, with one entry per source. Posts past the total cap are dropped from the
// per-source archive too. A source with no stored state yet is listed as not fetched.
export function buildReads(states: Record<string, SourceState>, sources: Source[]): Reads {
  const items = sources
    .flatMap((s) => states[s.name]?.items ?? [])
    .sort(newestFirst)
    .slice(0, MAX_TOTAL_ITEMS);
  const kept = new Set(items);
  for (const s of sources) if (states[s.name]) states[s.name].items = states[s.name].items.filter((i) => kept.has(i));
  return {
    items,
    sources: sources.map((s) => {
      const st = states[s.name] ?? NOT_FETCHED;
      return { source: s.name, logo: s.logo, ok: st.ok, error: st.error, checkedAt: st.checkedAt, count: st.items.length, fetched: st.fetched };
    }),
  };
}

// When each source's read started, for reads that may not have finished. Notes written before sources were
// listed by time held a list of names and one time.
type Attempt = Record<string, string>;
function readAttempt(stored: unknown): Attempt {
  const raw = stored as { sources?: Attempt | string[]; at?: string } | null;
  if (!raw?.sources) return {};
  return Array.isArray(raw.sources) ? Object.fromEntries(raw.sources.map((name) => [name, raw.at ?? ''])) : raw.sources;
}

type SourceFetcher = (source: Source) => Promise<FeedItem[]>;

export const headOf = (reads: Reads): Reads => ({ ...reads, items: reads.items.slice(0, HEAD_ITEMS) });

// Stored dates are always toISOString() output, so comparing the text sorts by time without parsing a date per comparison
// (parsing inside the comparator cost about 4 ms for 1,000 posts, a third of the free plan's CPU limit).
const newestFirst = (a: StoredItem, b: StoredItem) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0);

// Posts a feed no longer lists stay in the archive. A post seen again takes the fresh copy.
function mergeItems(old: StoredItem[], fresh: StoredItem[]): StoredItem[] {
  const byLink = new Map(old.map((i) => [i.link, i]));
  for (const i of fresh) byLink.set(i.link, i);
  return [...byLink.values()].sort(newestFirst).slice(0, MAX_ITEMS_PER_SOURCE);
}

const message = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason));

const escapeXml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function renderRss(items: StoredItem[], siteUrl: string, now: Date): string {
  const entries = items
    .map(
      (i) => `<item>
<title>${escapeXml(`${i.source}: ${i.title}`)}</title>
<link>${escapeXml(i.link)}</link>
<guid isPermaLink="true">${escapeXml(i.link)}</guid>
<description>${escapeXml(i.summary)}</description>
<pubDate>${new Date(i.date).toUTCString()}</pubDate>
</item>`,
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
<channel>
<title>Reads</title>
<link>${escapeXml(siteUrl)}/</link>
<description>Latest posts from other engineering blogs.</description>
<lastBuildDate>${now.toUTCString()}</lastBuildDate>
${entries}
</channel>
</rss>
`;
}

function isDue(state: SourceState | undefined, source: Source, now: Date): boolean {
  if (!state?.checkedAt || state.feedUrl !== feedKey(source) || state.version !== CACHE_VERSION) return true;
  const age = now.getTime() - Date.parse(state.checkedAt);
  return age >= (state.ok || state.permanent ? CACHE_TTL_MS : RETRY_AFTER_MS);
}

// Fetches the SOURCES_PER_RUN most overdue sources whose cache has expired, merges them into the
// stored state, and writes everything back with a single KV put. When every source is still
// cached it writes nothing.
export async function runIngest(
  env: Env,
  sources: Source[],
  fetcher: SourceFetcher = fetchFeed,
  now: Date = new Date(),
  ai?: AiClassifier,
): Promise<StoredState> {
  const prev = await env.FEEDS.get<StoredAggregate>(KEY, 'json');
  const attempt = readAttempt(await env.FEEDS.get(ATTEMPT_KEY, 'json'));
  const withFeeds = sources.filter((s) => s.feedUrl);
  const checkedAt = now.toISOString();
  const states: Record<string, SourceState> = { ...(prev?.sources ?? {}) };
  // The list and feed for what is stored now, built the same way after a run that read nothing.
  const finish = (aiUsage?: StoredAggregate['aiUsage']): StoredState => {
    const reads = buildReads(states, sources);
    return { sources: states, ...(aiUsage ? { aiUsage } : {}), rss: renderRss(reads.items.slice(0, RSS_ITEMS), env.SITE_URL, now), reads };
  };
  // Only against a stored state: with none (a fresh deploy) there is nothing the note could be compared to.
  const crashed = withFeeds.filter((s) => {
    const started = Date.parse(attempt[s.name] ?? '');
    return prev && started <= now.getTime() && (Date.parse(states[s.name]?.checkedAt ?? '') || 0) < started;
  });
  for (const s of crashed) {
    states[s.name] = { feedUrl: feedKey(s), version: CACHE_VERSION, fetched: states[s.name]?.fetched, ok: false, error: CRASH_ERROR, permanent: true, checkedAt, items: states[s.name]?.items ?? [] };
  }
  const age = (s: Source) => Date.parse(states[s.name]?.checkedAt ?? '') || 0;
  const picks = withFeeds
    .filter((s) => isDue(states[s.name], s, now))
    .sort((a, b) => age(a) - age(b))
    .slice(0, SOURCES_PER_RUN);

  const sameList = !!prev && Object.keys(prev.sources).length === sources.length && sources.every((s) => s.name in prev.sources);
  if (prev && picks.length === 0 && sameList && !crashed.length) return finish(prev.aiUsage);

  // Reads that may still be unfinished stay in the note: if this run dies too, a later one still knows about them.
  // Before this, each note named only the latest read, so two feeds that each ran out of time in turn were never recorded.
  if (picks.length) {
    const open = Object.fromEntries(crashed.map((s) => [s.name, attempt[s.name]]));
    await env.FEEDS.put(ATTEMPT_KEY, JSON.stringify({ sources: { ...open, ...Object.fromEntries(picks.map((s) => [s.name, checkedAt])) } }));
  }
  const results = await Promise.allSettled(picks.map((s) => fetcher(s)));

  // Posts the rules were unsure about (weak match or only the blog's label) go to the AI stage, newest first, unless
  // the AI already placed them on an earlier fetch (that answer is kept, so a post is never embedded twice).
  const today = checkedAt.slice(0, 10);
  const usedToday = prev?.aiUsage?.day === today ? prev.aiUsage.tokens : 0;
  const stored = new Map(picks.flatMap((s) => states[s.name]?.items ?? []).map((i) => [i.link, i]));
  let aiTopics = new Map<string, string[]>();
  let aiTokens = 0;
  if (ai) {
    const candidates = results
      .flatMap((r) => (r.status === 'fulfilled' ? r.value : []))
      .filter((i) => (i.by === 'weak' || i.by === 'label') && stored.get(i.link)?.by !== 'ai')
      .sort((a, b) => b.date.valueOf() - a.date.valueOf());
    if (candidates.length) ({ topics: aiTopics, tokens: aiTokens } = await ai(candidates, DAILY_TOKEN_CAP - usedToday));
  }

  picks.forEach((source, i) => {
    const result = results[i];
    if (result.status === 'fulfilled') {
      states[source.name] = {
        feedUrl: feedKey(source),
        version: CACHE_VERSION,
        fetched: result.value.length,
        ok: true,
        checkedAt,
        items: mergeItems(
          states[source.name]?.items ?? [],
          result.value.map((item) => {
            const base = { ...item, date: item.date.toISOString() };
            const before = stored.get(item.link);
            if (before?.by === 'ai' && before.categories) return { ...base, categories: before.categories, by: 'ai' as const };
            const picked = aiTopics.get(item.link);
            return picked ? { ...base, categories: picked, by: 'ai' as const } : base;
          }),
        ),
      };
    } else {
      // Keep the last good items so a temporary failure does not empty the list.
      states[source.name] = {
        feedUrl: feedKey(source),
        version: CACHE_VERSION,
        fetched: states[source.name]?.fetched,
        ok: false,
        error: message(result.reason),
        permanent: result.reason instanceof FeedError && !result.reason.retryable,
        checkedAt,
        items: states[source.name]?.items ?? [],
      };
    }
  });

  for (const s of sources) {
    if (!s.feedUrl) states[s.name] = { ok: false, error: 'No feed URL configured', checkedAt: null, items: [] };
    else if (!states[s.name]) states[s.name] = { ...NOT_FETCHED };
  }

  const next = finish(ai ? { day: today, tokens: usedToday + aiTokens } : prev?.aiUsage);

  const aggregate: StoredAggregate = { sources: next.sources, ...(next.aiUsage ? { aiUsage: next.aiUsage } : {}) };
  await env.FEEDS.put(KEY, JSON.stringify(aggregate));
  // The finished /reads.json body, so a visitor's request can send it as it is instead of loading and parsing all of `aggregate`.
  await env.FEEDS.put(READS_KEY, JSON.stringify(next.reads));
  await env.FEEDS.put(HEAD_KEY, JSON.stringify(headOf(next.reads)));
  return next;
}
