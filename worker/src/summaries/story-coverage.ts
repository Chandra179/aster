// Pure outlet selection shared by browser coverage comparison and Worker story summaries.

export interface CoveragePost {
  link: string;
  outlet: string;
  title: string;
  summary: string;
  date: string;
}

const wordSet = (text: string): Set<string> => new Set((text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []));
const jaccard = (a: Set<string>, b: Set<string>) => {
  let both = 0;
  for (const w of a) if (b.has(w)) both++;
  return a.size + b.size - both ? both / (a.size + b.size - both) : 0;
};

// Each outlet counts once, by its newest post, in newest-first order.
export function newestOutlets(posts: readonly CoveragePost[]): CoveragePost[] {
  const newest = new Map<string, CoveragePost>();
  for (const p of posts) {
    const have = newest.get(p.outlet);
    if (!have || p.date > have.date) newest.set(p.outlet, p);
  }
  return [...newest.values()].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.outlet < b.outlet ? -1 : 1));
}

// Start with the report whose words overlap the others most, then take reports least like those already chosen.
// Short descriptions count for half; ties go to newer posts. This selects varied wording, not factual differences.
export function pickOutlets(posts: readonly CoveragePost[], max = 6): CoveragePost[] {
  const all = newestOutlets(posts);
  if (all.length <= max) return all;
  const sets = all.map((p) => wordSet(`${p.title} ${p.summary}`));
  const weight = all.map((p) => (p.summary.trim().length >= 40 ? 1 : 0.5));
  const chosen: number[] = [];
  let first = 0;
  let firstScore = -1;
  all.forEach((_, i) => {
    const score = weight[i]! * sets.reduce((t, s, j) => (j === i ? t : t + jaccard(sets[i]!, s)), 0);
    if (score > firstScore) {
      first = i;
      firstScore = score;
    }
  });
  chosen.push(first);
  while (chosen.length < max) {
    let next = -1;
    let nextScore = -1;
    all.forEach((_, i) => {
      if (chosen.includes(i)) return;
      const score = weight[i]! * (1 - Math.max(...chosen.map((c) => jaccard(sets[i]!, sets[c]!))));
      if (score > nextScore) {
        next = i;
        nextScore = score;
      }
    });
    chosen.push(next);
  }
  return chosen.map((i) => all[i]!).sort((a, b) => (a.date < b.date ? 1 : -1));
}

// When the summary does not pass the check, the page shows what one outlet said instead: the post whose words overlap those of
// the other posts most (ties: the newest).
export function centralPost(posts: CoveragePost[]): { outlet: string; text: string; link: string } {
  const sets = posts.map((p) => wordSet(`${p.title} ${p.summary}`));
  let best = 0;
  let bestScore = -1;
  posts.forEach((p, i) => {
    const score = sets.reduce((t, s, j) => (j === i ? t : t + jaccard(sets[i]!, s)), 0);
    if (score > bestScore || (score === bestScore && p.date > posts[best]!.date)) {
      best = i;
      bestScore = score;
    }
  });
  const p = posts[best]!;
  const text = (p.summary.trim().length >= 40 ? p.summary.trim() : p.title.trim()).slice(0, 300);
  return { outlet: p.outlet, text, link: p.link };
}

