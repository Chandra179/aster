// "Top stories" of the New tab: the new posts grouped by what they are about, the stories several blogs covered first. Blogs
// have no vectors (only the News lanes do), so two posts count as the same story when their titles share enough words.
export interface DigestPost {
  source: string;
  title: string;
  link: string;
  date: string;
}

export interface DigestEntry<T extends DigestPost> {
  // The first post of the story.
  lead: T;
  // The other blogs' posts about it, newest first. Empty for a post nobody else wrote about.
  others: T[];
  // How many different blogs wrote about it, the lead's included.
  blogs: number;
}

const STOP = new Set(
  'the and for with from that this you your are was were has have had how why what when who our out new not but can will all its into over more most just than then them they their about using use used get got make made now one two via per vs its'.split(' '),
);
// A word in a title that says what it is about: letters and digits, at least three of them, and not a filler word. A trailing s
// is dropped so "database" and "databases" are the same word.
export function titleWords(title: string): Set<string> {
  const words = new Set<string>();
  for (const w of title.toLowerCase().split(/[^\p{L}\p{N}+#.]+/u)) {
    const bare = w.replace(/^\.+|\.+$/g, '');
    const t = /[.+#]/.test(bare) ? bare : bare.replace(/s$/, '');
    if (t.length >= 3 && !STOP.has(t)) words.add(t);
  }
  return words;
}

// Whether two titles share enough words to be one story: three or more words that are half of the shorter title, or two words
// that are nearly all of it (a short title such as "Postgres 18 released" against "Postgres 18 is out").
export function sameStory(shared: number, a: number, b: number): boolean {
  const ratio = shared / Math.min(a, b);
  return (shared >= 3 && ratio >= 0.5) || (shared >= 2 && ratio >= 0.9);
}

// A word in more posts than this is too common to say anything about a story, and would make every pair a candidate.
const COMMON = 40;

// The stories among `posts`, the ones several blogs covered first (most blogs, then newest), then single posts, newest
// first, up to `limit`. Posts of one blog are never joined into a story.
export function buildDigest<T extends DigestPost>(posts: readonly T[], limit = 15): DigestEntry<T>[] {
  const words = posts.map((p) => titleWords(p.title));
  const index = new Map<string, number[]>();
  words.forEach((set, i) => {
    for (const w of set) {
      const list = index.get(w);
      if (list) list.push(i);
      else index.set(w, [i]);
    }
  });
  const parent = posts.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
    return i;
  };
  for (let i = 0; i < posts.length; i++) {
    const shared = new Map<number, number>();
    for (const w of words[i]!) {
      const list = index.get(w)!;
      if (list.length > COMMON) continue;
      for (const j of list) if (j > i && posts[j]!.source !== posts[i]!.source) shared.set(j, (shared.get(j) ?? 0) + 1);
    }
    for (const [j, n] of shared) if (sameStory(n, words[i]!.size, words[j]!.size)) parent[find(j)] = find(i);
  }
  const groups = new Map<number, T[]>();
  posts.forEach((p, i) => {
    const root = find(i);
    const list = groups.get(root);
    if (list) list.push(p);
    else groups.set(root, [p]);
  });
  const time = (p: T) => Date.parse(p.date) || 0;
  const entries = [...groups.values()].map((members): DigestEntry<T> => {
    const byTime = [...members].sort((a, b) => time(a) - time(b));
    const [lead, ...rest] = byTime as [T, ...T[]];
    // Only one post per other blog is listed.
    const seen = new Set([lead.source]);
    const others = rest.filter((p) => !seen.has(p.source) && seen.add(p.source)).reverse();
    return { lead, others, blogs: 1 + others.length };
  });
  const newest = (e: DigestEntry<T>) => Math.max(time(e.lead), ...e.others.map(time));
  entries.sort((a, b) => b.blogs - a.blogs || newest(b) - newest(a));
  return entries.slice(0, limit);
}
