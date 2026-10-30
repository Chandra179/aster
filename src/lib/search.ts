import MiniSearch from 'minisearch';

// Searching posts in the browser: every typed word has to match the start of a word in the post, and a title match
// counts for more than a source or topic match, which counts for more than a summary match. Only when nothing matches
// that way, words of 5+ letters may be one typo away, so a normal query never gets looser by accident.
export interface Searchable {
  link: string;
  source: string;
  title: string;
  summary?: string;
}

export type SearchIndex = MiniSearch;

export const BOOST = { title: 3, source: 2, topics: 2, summary: 1 };
export const MIN_TYPO_LENGTH = 5;
// Words of a query that are used; the rest are ignored so a pasted paragraph cannot make the typo-tolerant retry slow.
export const MAX_QUERY_TERMS = 8;

const WORD = /[\p{L}\p{N}]+/gu;

// The words of a query, lowercased. Anything that is not a letter or digit separates words.
export const queryTerms = (query: string): string[] => query.toLowerCase().match(WORD) ?? [];

export function buildIndex<T extends Searchable>(items: T[], topicsOf: (item: T) => string[]): SearchIndex {
  const index = new MiniSearch({
    fields: ['title', 'source', 'topics', 'summary'],
    idField: 'link',
    searchOptions: { boost: BOOST },
  });
  const seen = new Set<string>();
  index.addAll(
    items
      .filter((i) => !seen.has(i.link) && !!seen.add(i.link))
      .map((i) => ({ link: i.link, title: i.title, source: i.source, topics: topicsOf(i).join(' '), summary: i.summary ?? '' })),
  );
  return index;
}

// Links of the matching posts, best match first. `fuzzy` is true when only the typo-tolerant retry found anything.
export function searchLinks(index: SearchIndex, query: string): { links: string[]; fuzzy: boolean } {
  const terms = queryTerms(query).slice(0, MAX_QUERY_TERMS);
  if (!terms.length) return { links: [], fuzzy: false };
  const text = terms.join(' ');
  const exact = index.search(text, { prefix: true, combineWith: 'AND' });
  if (exact.length) return { links: exact.map((r) => r.id as string), fuzzy: false };
  const close = index.search(text, {
    prefix: true,
    combineWith: 'AND',
    fuzzy: (term) => (term.length >= MIN_TYPO_LENGTH ? 1 : false),
  });
  return { links: close.map((r) => r.id as string), fuzzy: close.length > 0 };
}

export interface Segment {
  text: string;
  hit: boolean;
}

// Splits text into plain and matched parts: the start of each word that a query word is the beginning of.
export function highlight(text: string, query: string): Segment[] {
  const terms = queryTerms(query);
  if (!terms.length) return [{ text, hit: false }];
  const out: Segment[] = [];
  let last = 0;
  for (const m of text.matchAll(WORD)) {
    const word = m[0].toLowerCase();
    const term = terms.filter((t) => word.startsWith(t)).sort((a, b) => b.length - a.length)[0];
    if (!term) continue;
    if (m.index > last) out.push({ text: text.slice(last, m.index), hit: false });
    out.push({ text: text.slice(m.index, m.index + term.length), hit: true });
    last = m.index + term.length;
  }
  if (last < text.length) out.push({ text: text.slice(last), hit: false });
  return out;
}
