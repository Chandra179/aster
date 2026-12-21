export const BLUESKY = 'Bluesky · Unverified';
export interface Discussion {
  author: string;
  text: string;
  external?: { url: string; title: string };
  accounts: number;
  posts: { author: string; link: string }[];
}
export interface SocialPost {
  link: string;
  source: string;
  title: string;
  date: string;
  summary: string;
  discussion: Discussion;
}

// Keep this subset plain text. No URLs, field selectors or boolean expressions.
export function normalizeSearch(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 100 || /\p{C}/u.test(raw)) return null;
  const q = raw.normalize('NFKC').trim().replace(/ +/g, ' ');
  if (q.length > 100 || q.split(' ').length > 8 || /\b(?:AND|OR|NOT)\b/.test(q)) return null;
  if (!/^[\p{L}\p{N}][\p{L}\p{N}\p{M} ]*$/u.test(q)) return null;
  return (q.match(/[\p{L}\p{N}]/gu) ?? []).length >= 2 ? q : null;
}

const skip = new Set(('the and but for from with after over into says said has have had its his her their this that how why what who are was were will amid new live updates report reports more than not out off about all ' +
  'yang dan dari untuk dalam dengan pada saat ini itu kata akan usai jadi atau bisa hingga soal oleh tidak').split(' '));

function words(text: string) {
  return text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu) ?? [];
}

// Prefer headline terms repeated by other reports, breaking ties in headline order.
export function storyQuery(headline: string, titles: string[]): string | null {
  const reports = titles.map((title) => new Set(words(title)));
  const terms = [...new Set(words(headline))].filter((word) =>
    (word.length >= 3 || ['us', 'uk', 'eu', 'un', 'ai'].includes(word)) &&
    /\p{L}/u.test(word) && !skip.has(word) && word.length <= 32);
  const hits = (term: string) => reports.filter((report) => report.has(term)).length;
  terms.sort((a, b) => hits(b) - hits(a));
  return terms.length < 2 ? null : normalizeSearch(terms.slice(0, 3).join(' '));
}

export function matchesStory(q: string, discussion: Discussion): boolean {
  const terms = new Set(words(discussion.text + ' ' + (discussion.external?.title ?? '')));
  return q.split(' ').filter((term) => terms.has(term)).length >= 2;
}

export interface CardActivity {
  discussions: number;
  accounts: number;
  trending: boolean;
  sampledAt: number;
  score?: number;
  recent?: number;
  previous?: number;
  covered?: boolean;
}

export const CARD_TTL = 10 * 60_000;
export const CARD_LINKS = 12;
