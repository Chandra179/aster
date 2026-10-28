import { XMLParser } from 'fast-xml-parser';

export interface Source {
  name: string;
  siteUrl: string;
  feedUrl: string | null;
}

export interface FeedItem {
  source: string;
  title: string;
  link: string;
  date: Date;
  summary: string;
}

export interface SourceStatus {
  source: string;
  ok: boolean;
  count: number;
  error?: string;
}

const MAX_PER_SOURCE = 10;
const SUMMARY_MAX = 300;
const FETCH_TIMEOUT_MS = 10_000;

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  htmlEntities: true,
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

function summarize(html: string): string {
  const plain = html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  return plain.length > SUMMARY_MAX ? `${plain.slice(0, SUMMARY_MAX - 1).trimEnd()}…` : plain;
}

// Atom links are elements with an href attribute; prefer rel="alternate".
function atomLink(links: unknown): string {
  const list = toArray(links as Node | Node[]);
  const alternate = list.find((l) => (l['@_rel'] ?? 'alternate') === 'alternate') ?? list[0];
  return alternate?.['@_href'] ?? '';
}

function rawEntries(doc: Node): Node[] {
  if (doc.rss?.channel) {
    return toArray(doc.rss.channel.item).map((i: Node) => ({
      title: text(i.title),
      link: text(i.link),
      date: text(i.pubDate ?? i['dc:date']),
      summary: text(i.description ?? i['content:encoded']),
    }));
  }
  if (doc.feed) {
    return toArray(doc.feed.entry).map((e: Node) => ({
      title: text(e.title),
      link: atomLink(e.link),
      date: text(e.published ?? e.updated),
      summary: text(e.summary ?? e.content),
    }));
  }
  throw new Error('Unrecognized feed format (expected RSS 2.0 or Atom)');
}

// Parses one feed document into the newest items for a source.
export function parseFeed(xml: string, source: string): FeedItem[] {
  return rawEntries(parser.parse(xml))
    .filter((e) => e.title && e.link && !Number.isNaN(Date.parse(e.date)))
    .map((e) => ({
      source,
      title: e.title,
      link: e.link,
      date: new Date(e.date),
      summary: summarize(e.summary),
    }))
    .sort((a, b) => b.date.valueOf() - a.date.valueOf())
    .slice(0, MAX_PER_SOURCE);
}

async function fetchFeed(source: Source): Promise<FeedItem[]> {
  if (!source.feedUrl) throw new Error('No feed URL configured');
  const res = await fetch(source.feedUrl, {
    headers: { 'user-agent': 'engineering-blog-aggregator' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return parseFeed(await res.text(), source.name);
}

// One failing source never fails the build; its error is reported instead.
export async function loadAllFeeds(sources: Source[]): Promise<{ items: FeedItem[]; statuses: SourceStatus[] }> {
  const results = await Promise.allSettled(sources.map(fetchFeed));
  const statuses: SourceStatus[] = [];
  const items: FeedItem[] = [];

  results.forEach((result, i) => {
    const name = sources[i].name;
    if (result.status === 'fulfilled') {
      items.push(...result.value);
      statuses.push({ source: name, ok: true, count: result.value.length });
    } else {
      const error = result.reason instanceof Error ? result.reason.message : String(result.reason);
      statuses.push({ source: name, ok: false, count: 0, error });
    }
  });

  items.sort((a, b) => b.date.valueOf() - a.date.valueOf());
  return { items, statuses };
}
