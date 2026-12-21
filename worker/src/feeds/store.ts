import type { CategoryBy } from '../../../src/lib/feeds/categories.ts';
import type { Source } from '../../../src/lib/feeds/feeds.ts';
import { publicError } from './public-error.ts';

export const KEY = 'aggregate';
export const READS_KEY = 'reads-json';
// The newest posts of every source, small enough to arrive fast so the page can draw before the full list does.
export const HEAD_KEY = 'reads-head';

// The cron runs inside the free plan's 10 ms CPU limit, and turning ~1,000 posts into objects and back costs more than
// that. So `aggregate` is kept as text, one line per source, and a run only parses the source it is reading now: the
// other lines are copied as text, and the lists the page loads are joined from the same text.

export interface StoredItem {
  source: string;
  title: string;
  link: string;
  date: string;
  summary: string;
  categories?: string[];
  by?: CategoryBy;
}

export interface SourceMeta {
  name: string;
  feedUrl?: string;
  version?: number;
  // Items the feed itself listed on the last good fetch (before merging with the archive).
  fetched?: number;
  ok: boolean;
  error?: string;
  // The failure cannot be fixed by retrying, so it waits out the full cache time.
  permanent?: boolean;
  checkedAt: string | null;
  // Posts kept for this source.
  count: number;
  // How long a good read of this source is trusted before it is read again (see refreshAfterMs in ingest.ts). Missing
  // on state written before this existed, which then uses the default.
  ttlMs?: number;
  // What the server sent with the last good fetch, handed back so an unchanged feed answers "not modified".
  etag?: string;
  lastModified?: string;
  // A failing site asked us to wait longer than the usual retry delay. Do not read before this time.
  retryAt?: string;
}

export interface PublicSource {
  source: string;
  logo?: string;
  ok: boolean;
  error?: string;
  checkedAt: string | null;
  count: number;
  fetched?: number;
}

// The shape of /reads.json and /reads-head.json.
export interface Reads {
  items: StoredItem[];
  sources: PublicSource[];
}

export interface Header {
  // The source list used to build the published copies. Missing on older state, which must be republished once.
  sourceNames?: string[];
  // Estimated tokens sent to the AI stage today, to stay under the free daily allowance.
  aiUsage?: { day: string; tokens: number };
  // The state was started over (its old format was too big to read) and the list the page gets is not replaced
  // until every source has been read once, so the page does not shrink while it refills.
  hold?: boolean;
}

// `posts` is three JSON arrays joined by tabs: LIST (the newest posts, the ones the page lists), REST (older ones kept
// so a post the feed no longer lists stays) and HEAD (the newest few, for the page's quick first draw). JSON.stringify
// never writes a raw tab or newline, so both are safe separators.
export interface StoredLine {
  meta: SourceMeta;
  posts: string;
}

interface Aggregate {
  header: Header;
  lines: Map<string, StoredLine>;
}

const FORMAT = 'v2';
export const LIST_ITEMS = 30;
const REST_ITEMS = 20;
export const HEAD_PER_SOURCE = 3;
export const MAX_ITEMS_PER_SOURCE = LIST_ITEMS + REST_ITEMS;
export const NO_POSTS = '[]\t[]\t[]';

// Stored dates are always toISOString() output, so comparing the text sorts by time without parsing a date per
// comparison (parsing inside the comparator cost about 4 ms for 1,000 posts).
export const newestFirst = (a: StoredItem, b: StoredItem) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0);

// Returns null for no state or for the old JSON format, which is never parsed (it is too big for the CPU limit).
export function parseAggregate(text: string | null): Aggregate | null {
  if (!text || !text.startsWith(`${FORMAT} `)) return null;
  const rows = text.split('\n');
  const header = JSON.parse(rows[0].slice(FORMAT.length + 1)) as Header;
  const lines = new Map<string, StoredLine>();
  for (let i = 1; i < rows.length; i++) {
    const cut = rows[i].indexOf('\t');
    if (cut < 0) continue;
    const meta = JSON.parse(rows[i].slice(0, cut)) as SourceMeta;
    lines.set(meta.name, { meta, posts: rows[i].slice(cut + 1) });
  }
  return { header, lines };
}

export function serializeAggregate(header: Header, lines: StoredLine[]): string {
  return [`${FORMAT} ${JSON.stringify(header)}`, ...lines.map((l) => `${JSON.stringify(l.meta)}\t${l.posts}`)].join('\n');
}

// The posts kept for one source, newest first.
export function readPosts(posts: string): StoredItem[] {
  const [list, rest] = posts.split('\t');
  return [...(JSON.parse(list) as StoredItem[]), ...(JSON.parse(rest) as StoredItem[])];
}

// `items` must be newest first and at most MAX_ITEMS_PER_SOURCE long.
export function writePosts(items: StoredItem[]): string {
  return [items.slice(0, LIST_ITEMS), items.slice(LIST_ITEMS), items.slice(0, HEAD_PER_SOURCE)].map((p) => JSON.stringify(p)).join('\t');
}

// One entry per source, in the order of the sources list.
export function publicSources(sources: Source[], lines: Map<string, StoredLine>): PublicSource[] {
  return sources.map((s) => {
    const m = lines.get(s.name)?.meta;
    if (!s.feedUrl) return { source: s.name, logo: s.logo, ok: false, error: 'No feed URL configured', checkedAt: null, count: 0 };
    if (!m) return { source: s.name, logo: s.logo, ok: false, error: 'Not fetched yet', checkedAt: null, count: 0 };
    return { source: s.name, logo: s.logo, ok: m.ok, error: publicError(m.error) ?? undefined, checkedAt: m.checkedAt, count: m.count, fetched: m.fetched };
  });
}

const inside = (jsonArray: string) => jsonArray.slice(1, -1);

// The text of /reads.json and /reads-head.json, joined from the stored lines without parsing any post. The posts are
// grouped by source, not sorted; the page sorts them.
export function publishedTexts(sources: Source[], lines: Map<string, StoredLine>): { full: string; head: string } {
  const list: string[] = [];
  const head: string[] = [];
  for (const s of sources) {
    const parts = lines.get(s.name)?.posts.split('\t');
    if (!parts) continue;
    if (parts[0].length > 2) list.push(inside(parts[0]));
    if (parts[2].length > 2) head.push(inside(parts[2]));
  }
  const tail = `],"sources":${JSON.stringify(publicSources(sources, lines))}}`;
  return { full: `{"items":[${list.join(',')}${tail}`, head: `{"items":[${head.join(',')}${tail}` };
}
