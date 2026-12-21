import { fetchFeedConditional, feedKey, FeedError, type FeedItem, type FetchResult, type Source, type Validators } from '../../../src/lib/feeds/feeds.ts';
import { categorize, withSubtopics } from '../../../src/lib/feeds/categories.ts';
import { DAILY_TOKEN_CAP, type AiClassifier } from '../ai/ai-classify.ts';
import type { Env } from '../env.ts';
import { CACHE_TTL_MS, CRASH_ERROR, refreshAfterMs, RETRY_AFTER_MS } from './refresh.ts';
import {
  HEAD_KEY,
  KEY,
  MAX_ITEMS_PER_SOURCE,
  READS_KEY,
  NO_POSTS,
  newestFirst,
  parseAggregate,
  publicSources,
  publishedTexts,
  readPosts,
  serializeAggregate,
  writePosts,
  type Header,
  type PublicSource,
  type SourceMeta,
  type StoredItem,
  type StoredLine,
} from './store.ts';

// Written before a source is read. A run that runs out of CPU time dies without recording anything, so the next
// run finds this note, sees the source was never recorded, and puts it to the back of the line instead of
// picking the same source again forever.
export const ATTEMPT_KEY = 'ingest-attempt';
// One source per run keeps each scheduled invocation inside the free plan's 10 ms CPU limit.
// A 125 KB feed parses in about 5 ms in Node, so two per run is too close to the limit.
const SOURCES_PER_RUN = 1;
// Bump when fetching, parsing or the topic rules change (caps, summary length, the word lists and source labels in
// categories.ts and sources.json): cached sources from an older version are fetched again instead of waiting out the
// cache time, and the posts they kept are sorted into topics again.
export const CACHE_VERSION = 13;
// What a run reports. The posts are parsed only when asked for: only the AI topic builder and tests need them.
export interface IngestResult {
  sources: PublicSource[];
  aiUsage?: Header['aiUsage'];
  posts(): StoredItem[];
}

// A fetcher may return just the posts, or a FetchResult carrying the validators and "not modified" (items null).
type SourceFetcher = (source: Source, previous?: Validators) => Promise<FeedItem[] | FetchResult>;
const asResult = (r: FeedItem[] | FetchResult): FetchResult => (Array.isArray(r) ? { items: r } : r);
// The longest a site's own Retry-After can keep a source waiting.
const MAX_RETRY_AFTER_MS = 24 * 60 * 60 * 1000;

// Posts a feed no longer lists stay in the archive. A post seen again takes the fresh copy.
function mergeItems(old: StoredItem[], fresh: StoredItem[], keep = MAX_ITEMS_PER_SOURCE): StoredItem[] {
  const byLink = new Map(old.map((i) => [i.link, i]));
  for (const i of fresh) byLink.set(i.link, i);
  return [...byLink.values()].sort(newestFirst).slice(0, keep);
}

// A kept post the feed no longer lists is sorted into topics again from its stored title and summary (its tags were not
// kept), so a change to the rules reaches posts already stored. A clear rules match wins; otherwise an earlier AI answer
// stands, since asking the AI again would cost tokens for every kept post.
function recategorize(item: StoredItem, fallback?: string): StoredItem {
  const post = { tags: [], title: item.title, summary: item.summary };
  const { categories: topics, by } = categorize(post, fallback);
  if (by !== 'rules' && item.by === 'ai' && item.categories) return item;
  const categories = withSubtopics(topics, post);
  const { categories: _old, ...rest } = item;
  return { ...rest, ...(categories.length && { categories }), by };
}

const message = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason));

// A zero deadline gives new and replaced feeds first priority. Otherwise sort by
// deadline so a long-lived cache that just expired cannot jump ahead of an overdue retry.
function dueAt(meta: SourceMeta | undefined, source: Source): number {
  if (!meta?.checkedAt || meta.feedUrl !== feedKey(source)) return 0;
  const retryAt = Date.parse(meta.retryAt ?? '') || 0;
  const checked = Date.parse(meta.checkedAt) || 0;
  if (meta.ok && meta.version !== CACHE_VERSION) return Math.max(checked, retryAt);
  const wait = meta.ok ? (meta.ttlMs ?? CACHE_TTL_MS) : meta.permanent ? CACHE_TTL_MS : RETRY_AFTER_MS;
  return Math.max(checked + wait, retryAt);
}

// When each source's read started, for reads that may not have finished. Notes written before sources were
// listed by time held a list of names and one time.
type Attempt = Record<string, string>;
function readAttempt(stored: unknown): Attempt {
  const raw = stored as { sources?: Attempt | string[]; at?: string } | null;
  if (!raw?.sources) return {};
  return Array.isArray(raw.sources) ? Object.fromEntries(raw.sources.map((name) => [name, raw.at ?? ''])) : raw.sources;
}

// What the page shows for a source changed (not just the time it was checked), so the lists must be published again.
const shows = (a: StoredLine | undefined, b: StoredLine) =>
  !a || a.posts !== b.posts || a.meta.ok !== b.meta.ok || a.meta.error !== b.meta.error || a.meta.count !== b.meta.count || a.meta.fetched !== b.meta.fetched;

// Fetches the SOURCES_PER_RUN most overdue sources whose cache has expired and stores them. Only the sources read in
// this run are parsed; every other source stays the text it was. When every source is still cached it writes nothing.
export async function runIngest(
  env: Env,
  sources: Source[],
  fetcher: SourceFetcher = fetchFeedConditional,
  now: Date = new Date(),
  ai?: AiClassifier,
): Promise<IngestResult> {
  const text = await env.FEEDS.get(KEY, 'text');
  const prev = parseAggregate(text);
  const attempt = readAttempt(await env.FEEDS.get(ATTEMPT_KEY, 'json'));
  const withFeeds = sources.filter((s) => s.feedUrl);
  const sourceNames = sources.map((s) => s.name);
  const sourcesChanged = JSON.stringify(prev?.header.sourceNames) !== JSON.stringify(sourceNames);
  const checkedAt = now.toISOString();
  const lines = new Map(prev?.lines ?? []);
  // Stored state in the old format (one JSON object, too big to read in the free CPU time) is not read: start over,
  // and keep serving the list built from it until every source has been read again.
  const hold = prev ? !!prev.header.hold : text !== null;
  let changed = false;
  const result = (aiUsage?: Header['aiUsage']): IngestResult => ({
    sources: publicSources(sources, lines),
    ...(aiUsage ? { aiUsage } : {}),
    posts: () => sources.flatMap((s) => (lines.has(s.name) ? readPosts(lines.get(s.name)!.posts) : [])).sort(newestFirst),
  });

  // A timeout can kill the very first run before it writes an aggregate. Honor its
  // marker too, but don't let an old note block a restored or re-added source.
  const nowMs = now.getTime();
  const crashed = withFeeds.filter((s) => {
    const started = Date.parse(attempt[s.name] ?? '');
    return started <= nowMs && nowMs - started < CACHE_TTL_MS && (Date.parse(lines.get(s.name)?.meta.checkedAt ?? '') || 0) < started;
  });
  for (const s of crashed) {
    const before = lines.get(s.name);
    // The kept posts are not touched here, so the line does not claim the current version: the next read sorts them again.
    const meta: SourceMeta = { name: s.name, feedUrl: feedKey(s), version: before?.meta.version, fetched: before?.meta.fetched, ok: false, error: CRASH_ERROR, permanent: true, checkedAt, count: before?.meta.count ?? 0 };
    lines.set(s.name, { meta, posts: before?.posts ?? NO_POSTS });
    changed = true;
  }
  const due = withFeeds
    .map((source) => ({ source, deadline: dueAt(lines.get(source.name)?.meta, source) }))
    .filter(({ deadline }) => deadline <= nowMs)
    .sort((a, b) => a.deadline - b.deadline);
  const picks = due.slice(0, SOURCES_PER_RUN).map(({ source }) => source);
  if (due.length > picks.length) {
    const oldest = due.slice(picks.length).find(({ deadline }) => deadline > 0);
    console.log('ingest backlog', { queued: due.length - picks.length, oldestOverdueMs: oldest ? nowMs - oldest.deadline : 0 });
  }

  if (prev && picks.length === 0 && !crashed.length && !hold && !sourcesChanged && withFeeds.every((s) => lines.has(s.name))) return result(prev.header.aiUsage);

  // Reads that may still be unfinished stay in the note: if this run dies too, a later one still knows about them.
  // Before this, each note named only the latest read, so two feeds that each ran out of time in turn were never recorded.
  if (picks.length) {
    const open = Object.fromEntries(crashed.map((s) => [s.name, attempt[s.name]]));
    await env.FEEDS.put(ATTEMPT_KEY, JSON.stringify({ sources: { ...open, ...Object.fromEntries(picks.map((s) => [s.name, checkedAt])) } }));
  }
  // What the site told us about the copy we hold, so an unchanged feed can answer "not modified". Only sent for a
  // source whose last read worked, with the same feed address, so the stored posts really are that copy.
  const validators = (s: Source): Validators | undefined => {
    const m = lines.get(s.name)?.meta;
    return m?.ok && m.feedUrl === feedKey(s) && m.version === CACHE_VERSION && (m.etag || m.lastModified) ? { etag: m.etag, lastModified: m.lastModified } : undefined;
  };
  const results = await Promise.allSettled(picks.map(async (s) => asResult(await fetcher(s, validators(s)))));
  const reads = picks.map((source, i) => {
    const previous = lines.get(source.name);
    const posts = readPosts(previous?.posts ?? NO_POSTS);
    const current = previous?.meta.version === CACHE_VERSION;
    return { source, outcome: results[i], previous, posts, current };
  });

  // Posts the rules were unsure about (weak match or only the blog's label) go to the AI stage, newest first, unless
  // the AI already placed the same text on an earlier fetch.
  const today = checkedAt.slice(0, 10);
  const usedToday = prev?.header.aiUsage?.day === today ? prev.header.aiUsage.tokens : 0;
  // An AI answer from an older code version is not kept: the topic list or the rules changed, so the post is decided again.
  const stored = new Map(reads.flatMap((read) => read.current ? read.posts : []).map((i) => [i.link, i]));
  const cachedTopics = (item: FeedItem) => {
    const known = stored.get(item.link);
    return known?.by === 'ai' && known.title === item.title && known.summary === item.summary
      ? known.categories : undefined;
  };
  let aiTopics = new Map<string, string[]>();
  let aiTokens = 0;
  if (ai) {
    const candidates = results
      .flatMap((r) => (r.status === 'fulfilled' ? r.value.items ?? [] : []))
      .filter((i) => (i.by === 'weak' || i.by === 'label') && !cachedTopics(i))
      .sort((a, b) => b.date.valueOf() - a.date.valueOf());
    if (candidates.length) ({ topics: aiTopics, tokens: aiTokens } = await ai(candidates, DAILY_TOKEN_CAP - usedToday));
  }

  // The stored line of a source after this run, from what its read came back with.
  const lineOf = ({ source, outcome, previous: was, posts, current }: typeof reads[number]): StoredLine => {
    // Recheck kept posts when the topic rules change. Fresh posts replace matching links below.
    const archive = current ? posts : posts.map((item) => recategorize(item, source.category));
    const archivePosts = was && !current ? writePosts(archive) : was?.posts ?? NO_POSTS;
    if (outcome.status === 'fulfilled' && outcome.value.items === null) {
      // Not modified: the stored posts stand; only the check time and the answer are new, which the page does not show.
      const kept = was ?? { meta: { name: source.name, ok: true, checkedAt, count: 0 }, posts: NO_POSTS };
      return {
        meta: { ...kept.meta, feedUrl: feedKey(source), version: CACHE_VERSION, ok: true, error: undefined, permanent: undefined, retryAt: undefined, checkedAt, etag: outcome.value.etag ?? kept.meta.etag, lastModified: outcome.value.lastModified ?? kept.meta.lastModified },
        posts: archivePosts,
      };
    }
    if (outcome.status === 'fulfilled') {
      const fresh = outcome.value.items!;
      const oldLinks = new Set(posts.map((item) => item.link));
      const items = mergeItems(
        archive,
        fresh.map((item) => {
          const base = { ...item, source: source.name, date: item.date.toISOString() };
          if (item.by === 'rules') return base;
          const cached = cachedTopics(item);
          if (cached) return { ...base, categories: cached, by: 'ai' as const };
          const picked = aiTopics.get(item.link);
          return picked ? { ...base, categories: withSubtopics(picked, { tags: [], title: item.title, summary: item.summary }), by: 'ai' as const } : base;
        }),
        source.maxStored,
      );
      return { meta: { name: source.name, feedUrl: feedKey(source), version: CACHE_VERSION, fetched: fresh.length, ok: true, checkedAt, count: items.length, ttlMs: refreshAfterMs(items, fresh.some((i) => !oldLinks.has(i.link))), etag: outcome.value.etag, lastModified: outcome.value.lastModified }, posts: writePosts(items) };
    }
    // Keep the last good items so a temporary failure does not empty the list.
    const { reason } = outcome;
    const permanent = reason instanceof FeedError && !reason.retryable;
    const wait = reason instanceof FeedError ? reason.retryAfterMs ?? 0 : 0;
    const retryAt = wait > (permanent ? CACHE_TTL_MS : RETRY_AFTER_MS)
      ? new Date(now.getTime() + Math.min(wait, MAX_RETRY_AFTER_MS)).toISOString()
      : undefined;
    return {
      meta: {
        name: source.name,
        feedUrl: feedKey(source),
        version: CACHE_VERSION,
        fetched: was?.meta.fetched,
        ok: false,
        error: message(reason),
        permanent,
        retryAt,
        checkedAt,
        count: was?.meta.count ?? 0,
      },
      posts: archivePosts,
    };
  };

  for (const read of reads) {
    const line = lineOf(read);
    lines.set(read.source.name, line);
    changed ||= shows(read.previous, line);
  }

  const ordered = withFeeds.filter((s) => lines.has(s.name)).map((s) => lines.get(s.name)!);
  const ready = withFeeds.every((s) => lines.has(s.name));
  const holdNext = hold && !ready;
  const aiUsage = ai ? { day: today, tokens: usedToday + aiTokens } : prev?.header.aiUsage;
  // The finished /reads.json and /reads-head.json bodies, so a visitor's request can send them as they are. They are
  // written before the state: if this run dies in between, the next one reads the same source again and loses nothing.
  // A repeated failure with the same message changes only the check time, which the page does not show.
  if (!holdNext && (changed || hold || sourcesChanged)) {
    const published = publishedTexts(sources, lines);
    await env.FEEDS.put(READS_KEY, published.full);
    await env.FEEDS.put(HEAD_KEY, published.head);
  }
  await env.FEEDS.put(KEY, serializeAggregate({ sourceNames, ...(aiUsage ? { aiUsage } : {}), ...(holdNext ? { hold: true } : {}) }, ordered));
  return result(aiUsage);
}
