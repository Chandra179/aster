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
