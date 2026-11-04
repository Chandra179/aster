// The weekly research briefing's input: which posts the model is shown. No DOM, no Node-only APIs.

export interface BriefingPost {
  n: number;
  source: string;
  title: string;
  link: string;
  summary: string;
}

// The most posts one briefing reads, and how much of each description. About 40 x 300 characters is a few thousand tokens.
export const BRIEFING_POSTS = 40;
export const BRIEFING_DESCRIPTION_CHARS = 240;
// Fewer posts than this and a week has no themes worth writing.
export const MIN_BRIEFING_POSTS = 6;

interface Candidate {
  source: string;
  title: string;
  link: string;
  date: string;
  summary: string;
}

// The research posts dated from `start` (included) to `end` (not included), newest first, numbered from 1, one per link. `research`
// is the names of the sources that are research (kind Research in sources.json). The newest posts of each source go in first so one busy
// source (an arXiv list) does not fill the briefing alone: the cap is shared out a round at a time.
export function briefingPosts(items: readonly Candidate[], research: ReadonlySet<string>, start: number, end: number, max = BRIEFING_POSTS): BriefingPost[] {
  const seen = new Set<string>();
  const by = new Map<string, Candidate[]>();
  for (const i of [...items].sort((a, b) => (a.date < b.date ? 1 : -1))) {
    const t = Date.parse(i.date);
    if (!research.has(i.source) || !(t >= start && t < end) || seen.has(i.link)) continue;
    seen.add(i.link);
    (by.get(i.source) ?? by.set(i.source, []).get(i.source)!).push(i);
  }
  const picked: Candidate[] = [];
  for (let round = 0; picked.length < max; round++) {
    const row = [...by.values()].flatMap((list) => (list[round] ? [list[round]!] : []));
    if (!row.length) break;
    picked.push(...row.slice(0, max - picked.length));
  }
  return picked
    .sort((a, b) => (a.date < b.date ? 1 : -1))
    .map((p, i) => ({ n: i + 1, source: p.source, title: p.title.trim(), link: p.link, summary: p.summary.trim().slice(0, BRIEFING_DESCRIPTION_CHARS) }));
}
