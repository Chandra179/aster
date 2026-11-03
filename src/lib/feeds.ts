import { XMLParser } from 'fast-xml-parser';
import { categorize, withSubtopics, type CategoryBy } from './categories.ts';
import { isHttpUrl } from './url.ts';
import { isRedditHost, isRedditListing, parseRedditListing } from './reddit.ts';

export interface Source {
  name: string;
  siteUrl: string;
  feedUrl: string | null;
  // More feeds merged into this source (same name, logo and filter chip), e.g. a newsletter.
  extraFeedUrls?: string[];
  logo?: string;
  // Brand color; omit for black/near-black logos, which then follow the text color.
  logoColor?: string;
  // Topic used by the category filter, e.g. "AI and ML".
  category?: string;
  // What kind of blog it is: Engineering (the default) or Research. Only recorded; nothing filters or groups by it now.
  kind?: string;
  // How far to trust what the source publishes, shown as a label on its posts (see trust.ts). Unset means an edited outlet.
  trust?: string;
  // A Reddit listing (.json) keeps only posts scoring at least this much. Default 50.
  minScore?: number;
  // Posts of this source are never summarised, and its site is not added to the summary allow-list.
  noSummary?: boolean;
  // Keep at most this many posts of the source (default MAX_ITEMS_PER_SOURCE in worker/src/store.ts). Every run decodes and
  // rewrites all stored posts, so a source whose posts are replaced daily (Reddit) is kept short.
  maxStored?: number;
}

export interface FeedItem {
  source: string;
  title: string;
  link: string;
  date: Date;
  summary: string;
  // Up to two of our fixed topics, worked out from the post's tags, title and summary (see categories.ts); the blog's label otherwise.
  categories?: string[];
  // Which stage chose them: the word rules (clear or weak match), the blog's label, or the AI stage.
  by?: CategoryBy;
}

const MAX_PER_SOURCE = 100;
const SUMMARY_MAX = 200;
const FETCH_TIMEOUT_MS = 10_000;

// A feed is text from anyone: the user-added ones are chosen by the reader, and a blog can be taken over. What it can ask of the
// parser is limited here. Most of these are the library's own defaults, written out so that an upgrade which changes a default
// cannot loosen them unnoticed; feeds.test.ts holds the parser to them. A feed has no use for entities of its own, so only a few,
// each small, are allowed (a few old feeds declare `nbsp`), and an external one is always refused.
//
// maxTotalExpansions is left out on purpose. It counts every `&amp;` and `&lt;` too, so any number that stops a flood of declared
// entities also rejects an ordinary feed that carries its HTML escaped (thousands of `&lt;`). What bounds the custom entities is
// their number, their size and the length they expand to.
export const PARSER_LIMITS = {
  processEntities: { enabled: true, maxEntitySize: 1_000, maxEntityCount: 20, maxExpandedLength: 100_000 },
  // Real feeds nest a dozen levels at most (an Atom entry with XHTML content); this stops a run of unclosed tags.
  maxNestedTags: 100,
};

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  htmlEntities: true,
  ...PARSER_LIMITS,
});

type Node = Record<string, any>;

const toArray = <T>(value: T | T[] | undefined): T[] =>
  value === undefined ? [] : Array.isArray(value) ? value : [value];

// Text may arrive as a plain string, a number, or an element with attributes.
function text(value: unknown): string {
  const first = Array.isArray(value) ? value[0] : value;
  if (first === undefined || first === null) return '';
  if (typeof first === 'object') return text((first as Node)['#text']);
  return String(first).trim();
}

// hnrss.org (Hacker News) fills every description with "Article URL: ... Comments URL: ... Points: 99 # Comments: 12". That is
// no summary (and the link words would count as topic words), so it is dropped; an Ask or Show post keeps its own text.
const HN_BOILERPLATE = /\b(?:Article URL|Comments URL):\s*\S+|\bPoints:\s*\d+|#\s*Comments:\s*\d+/g;
const plainText = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(HN_BOILERPLATE, ' ').replace(/\s+/g, ' ').trim();

// arXiv's feeds list revised papers again ("replace", "replace-cross") next to new ones ("new", "cross"). A revision is
// an old post, not news, so it is left out. The description starts "arXiv:ID Announce Type: new Abstract: ", which says
// nothing about the paper and would use up a quarter of the summary.
const arxivRevision = (item: Node): boolean => /^replace/i.test(text(item['arxiv:announce_type']) || /Announce Type:\s*(\S+)/i.exec(text(item.description))?.[1] || '');
const ARXIV_PREFIX = /^arXiv:\S+\s+Announce Type:\s*\S+\s+Abstract:\s*/i;

function summarize(html: string): string {
  const plain = plainText(html);
  return plain.length > SUMMARY_MAX ? `${plain.slice(0, SUMMARY_MAX - 1).trimEnd()}…` : plain;
}

// A post's own tags: RSS <category>text</category> or Atom <category term="text"/>, one or many.
function tags(raw: unknown): string[] {
  return toArray(raw as Node | Node[]).map((c) => (typeof c === 'object' && c ? text(c['@_term'] ?? c['#text']) : text(c))).filter(Boolean);
}

// Atom links are elements with an href attribute; prefer rel="alternate".
function atomLink(links: unknown): string {
  const list = toArray(links as Node | Node[]);
  const alternate = list.find((l) => (l['@_rel'] ?? 'alternate') === 'alternate') ?? list[0];
  return alternate?.['@_href'] ?? '';
}

function rawEntries(doc: Node): Node[] {
  if (doc.rss?.channel) {
    return toArray(doc.rss.channel.item)
      .filter((i: Node) => !arxivRevision(i))
      .map((i: Node) => ({
        title: text(i.title),
        link: text(i.link),
        date: text(i.pubDate ?? i['dc:date']),
        summary: text(i.description ?? i['content:encoded']).replace(ARXIV_PREFIX, ''),
        tags: tags(i.category),
      }));
  }
  if (doc.feed) {
    return toArray(doc.feed.entry).map((e: Node) => ({
      title: text(e.title),
      link: atomLink(e.link),
      date: text(e.published ?? e.updated),
      summary: text(e.summary ?? e.content),
      tags: tags(e.category),
    }));
  }
  throw new Error('Unrecognized feed format (expected RSS 2.0 or Atom)');
}

// What a caller may change about reading a feed. News (worker/src/news.ts) is not sorted into the blog topics, so it skips that
// work, and reads fewer characters because it reads often and only needs the newest posts.
export interface FeedOptions {
  // Default true: sort each post into topics (categories.ts).
  categorize?: boolean;
  // Default FEED_MAX_CHARS.
  maxChars?: number;
}

// Parses one feed document into the newest items for a source.
export function parseFeed(xml: string, source: string, fallbackCategory?: string, options: FeedOptions = {}): FeedItem[] {
  return parseFeedWithTitle(xml, source, fallbackCategory, options).items;
}

// Like parseFeed, but also returns the feed's own title (empty when it has none).
export function parseFeedWithTitle(xml: string, source: string, fallbackCategory?: string, options: FeedOptions = {}): { title: string; items: FeedItem[] } {
  const doc = parser.parse(xml);
  const title = text(doc.rss?.channel?.title ?? doc.feed?.title);
  const items = rawEntries(doc)
    .filter((e) => e.title && isHttpUrl(e.link) && !Number.isNaN(Date.parse(e.date)))
    .map((e): FeedItem => {
      const base = { source, title: e.title, link: e.link, date: new Date(e.date), summary: summarize(e.summary) };
      if (options.categorize === false) return base;
      const post = { tags: e.tags, title: e.title, summary: plainText(e.summary) };
      const { categories: topics, by } = categorize(post, fallbackCategory);
      const categories = withSubtopics(topics, post);
      return { ...base, ...(categories.length && { categories }), by };
    })
    .sort((a, b) => b.date.valueOf() - a.date.valueOf())
    .slice(0, MAX_PER_SOURCE);
  return { title, items };
}

// retryable tells fetchWithRetry whether another attempt can help: network or TLS failures,
// timeouts, 408 and 5xx do; 404, 406, 429 and unparseable bodies do not. A 429 means the site asked us to slow down,
// so it is not asked again straight away (the cron waits out the cache time instead). retryAfterMs is the site's own
// Retry-After, when it sent one.
export class FeedError extends Error {
  retryable: boolean;
  retryAfterMs?: number;
  constructor(message: string, retryable: boolean, retryAfterMs?: number) {
    super(message);
    this.retryable = retryable;
    this.retryAfterMs = retryAfterMs;
  }
}

// Says who is asking, with a place to read about it; sites tolerate a named bot more than an anonymous one.
export const USER_AGENT = 'engineering-blog-aggregator/1.0 (+https://aster.chan179.com)';

// What a feed server told us about the copy we already hold, sent back so an unchanged feed answers 304 with no body.
export interface Validators {
  etag?: string;
  lastModified?: string;
}

// items is null when the server said the feed has not changed since the validators were issued.
export interface FetchResult extends Validators {
  items: FeedItem[] | null;
}

// All feed URLs of a source, as one string: changes when any of them changes.
export const feedKey = (source: Source) => [source.feedUrl, ...(source.extraFeedUrls ?? [])].join(' ');

// Fetches the main feed and any extra ones together. Posts are merged, deduplicated by link and capped. If some feeds
// fail, the ones that worked are used; only when all fail does it throw. A source with a single feed sends the validators
// from its last good fetch and may get "not modified" back (items null). A source with extra feeds always fetches them
// all, since one set of validators cannot describe several feeds.
export async function fetchFeedConditional(source: Source, previous?: Validators, options: FeedOptions = {}): Promise<FetchResult> {
  if (!source.feedUrl) throw new FeedError('No feed URL configured', false);
  if (isRedditListing(source.feedUrl)) return fetchReddit(source, previous);
  if (!source.extraFeedUrls?.length) return fetchOne(source.feedUrl, source.name, source.category, previous, options, isRedditHost(source.feedUrl) ? REDDIT_USER_AGENT : USER_AGENT);
  const urls = [source.feedUrl, ...source.extraFeedUrls];
  const results = await Promise.allSettled(urls.map((url) => fetchOne(url, source.name, source.category, undefined, options)));
  const fulfilled = results.filter((r): r is PromiseFulfilledResult<FetchResult> => r.status === 'fulfilled');
  if (!fulfilled.length) throw (results[0] as PromiseRejectedResult).reason;
  const byLink = new Map<string, FeedItem>();
  for (const { value } of fulfilled) for (const item of value.items!) if (!byLink.has(item.link)) byLink.set(item.link, item);
  return { items: [...byLink.values()].sort((a, b) => b.date.valueOf() - a.date.valueOf()).slice(0, MAX_PER_SOURCE) };
}

// Retry-After is either a number of seconds or a date; only a usable, positive wait is returned.
function retryAfterMs(res: Response): number | undefined {
  const raw = res.headers.get('retry-after');
  if (!raw) return undefined;
  const ms = /^\d+$/.test(raw.trim()) ? Number(raw) * 1000 : Date.parse(raw) - Date.now();
  return Number.isFinite(ms) && ms > 0 ? ms : undefined;
}

// One GET with the checks every feed shares: a network failure, "not modified" and an error status. Returns the response
// to read, or the "not modified" result when the validators still match.
async function request(url: string, accept: string, previous?: Validators, userAgent = USER_AGENT): Promise<Response | FetchResult> {
  let res: Response;
  try {
    res = await fetch(url, {
      headers: {
        'user-agent': userAgent,
        accept,
        ...(previous?.etag ? { 'if-none-match': previous.etag } : {}),
        ...(previous?.lastModified ? { 'if-modified-since': previous.lastModified } : {}),
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch (err) {
    throw new FeedError(err instanceof Error ? err.message : String(err), true);
  }
  if (res.status === 304 && (previous?.etag || previous?.lastModified)) return { items: null, ...previous };
  if (!res.ok) {
    throw new FeedError(`HTTP ${res.status}`, res.status === 408 || res.status >= 500, res.status === 429 || res.status === 503 ? retryAfterMs(res) : undefined);
  }
  return res;
}

export const REDDIT_MAX_CHARS = 400_000;
// Reddit's API rules ask for "<platform>:<app ID>:<version> (by /u/<username>)" and throttle generic agents. No Reddit
// username is known here, so the contact is the site address; add "(by /u/<name>)" if Reddit asks for it.
export const REDDIT_USER_AGENT = 'cloudflare-worker:com.chan179.aster:v1 (+https://aster.chan179.com)';

async function fetchReddit(source: Source, previous?: Validators): Promise<FetchResult> {
  const res = await request(source.feedUrl!, 'application/json', previous, REDDIT_USER_AGENT);
  if (!(res instanceof Response)) return res;
  const body = await decodeFeed(res);
  if (body.length > REDDIT_MAX_CHARS) throw new FeedError('Reddit listing too large', false);
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    // Reddit answers a blocked address with an HTML page and a 200.
    throw new FeedError('Reddit sent a page, not a listing (blocked?)', false);
  }
  try {
    return { items: parseRedditListing(json, source.name, source.minScore ?? 50, source.category), etag: res.headers.get('etag') ?? undefined };
  } catch (err) {
    throw new FeedError(err instanceof Error ? err.message : String(err), false);
  }
}

async function fetchOne(url: string, sourceName: string, category?: string, previous?: Validators, options: FeedOptions = {}, userAgent = USER_AGENT): Promise<FetchResult> {
  const res = await request(url, 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*', previous, userAgent);
  if (!(res instanceof Response)) return res;
  const items = parseFeed(limitFeedText(await decodeFeed(res), options.maxChars), sourceName, category, options);
  return { items, etag: res.headers.get('etag') ?? undefined, lastModified: res.headers.get('last-modified') ?? undefined };
}

// The body as text. Nearly every feed is UTF-8, but a few (Viet Nam News) are UTF-16, which res.text() would turn to noise.
export async function decodeFeed(res: Response): Promise<string> {
  return decodeFeedBytes(new Uint8Array(await res.arrayBuffer()));
}

export function decodeFeedBytes(bytes: Uint8Array): string {
  const [a, b] = bytes;
  // A byte order mark says which way round. Without one, an XML file in UTF-16 starts with an ASCII character ("<", a
  // space, a newline) next to a zero byte; UTF-8 never has a zero byte there.
  if (a === 0xff && b === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (a === 0xfe && b === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  if (a !== 0 && b === 0) return new TextDecoder('utf-16le').decode(bytes);
  if (a === 0 && b !== 0) return new TextDecoder('utf-16be').decode(bytes);
  return new TextDecoder('utf-8').decode(bytes);
}

// Parsing is CPU work and a scheduled run only has a few milliseconds of it. A feed longer than this keeps its
// newest posts (feeds list them first) and loses the rest, instead of running out of time and reading nothing.
export const FEED_MAX_CHARS = 100_000;

export function limitFeedText(text: string, max = FEED_MAX_CHARS): string {
  if (text.length <= max) return text;
  const rss = text.lastIndexOf('</item>', max);
  const atom = text.lastIndexOf('</entry>', max);
  if (rss < 0 && atom < 0) {
    // A feed whose first post alone is longer than the limit carries each article's full text (Carbon Brief). That text is
    // the bulk of it and the post's description is enough, so try again without it before giving up.
    const slim = text.replace(/<content:encoded[^>]*>[\s\S]*?<\/content:encoded>/g, '');
    if (slim.length < text.length) return limitFeedText(slim, max);
    throw new FeedError(`Feed is larger than ${Math.round(max / 1000)} KB and has no complete post to keep`, false);
  }
  return rss > atom ? `${text.slice(0, rss + 7)}</channel></rss>` : `${text.slice(0, atom + 8)}</feed>`;
}

export interface RetryOptions {
  retries?: number;
  baseMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

// Retries transient failures with exponential backoff: baseMs, 2x, 4x, ... (5, 10, 20, 40, 80 s by default).
export async function fetchWithRetry<T>(
  source: Source,
  { retries = 5, baseMs = 5000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }: RetryOptions,
  fetcher: (source: Source) => Promise<T>,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetcher(source);
    } catch (err) {
      const retryable = err instanceof FeedError ? err.retryable : false;
      if (!retryable || attempt >= retries) throw err;
      await sleep(baseMs * 2 ** attempt);
    }
  }
}
