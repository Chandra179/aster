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

// The stories among `posts`: the ones several blogs covered first (most blogs, then newest), then single posts, newest first.
// A post joins the story of the earliest post that it shares enough words with, so two stories are never joined through a post
// that overlaps both. Posts of one blog are never in the same story. The row for a story is its newest post (the one among the
// new posts the visitor has not seen), the other blogs' posts follow it newest first, one per blog. `limit` cuts the list.
export function buildDigest<T extends DigestPost>(posts: readonly T[], limit = Infinity): DigestEntry<T>[] {
  const time = (p: T) => Date.parse(p.date) || 0;
  const ordered = [...posts].sort((a, b) => time(a) - time(b));
  interface Group { anchor: Set<string>; members: T[]; sources: Set<string> }
  const groups: Group[] = [];
  // Word -> the groups whose first post has it.
  const index = new Map<string, number[]>();
  for (const post of ordered) {
    const words = titleWords(post.title);
    const shared = new Map<number, number>();
    for (const w of words) {
      const list = index.get(w);
      if (!list || list.length > COMMON) continue;
      for (const g of list) shared.set(g, (shared.get(g) ?? 0) + 1);
    }
    let best = -1;
    let bestShared = 0;
    for (const [g, n] of shared) {
      const group = groups[g]!;
      if (group.sources.has(post.source) || !sameStory(n, words.size, group.anchor.size)) continue;
      if (n > bestShared || (n === bestShared && g < best)) [best, bestShared] = [g, n];
    }
    if (best >= 0) {
      groups[best]!.members.push(post);
      groups[best]!.sources.add(post.source);
      continue;
    }
    groups.push({ anchor: words, members: [post], sources: new Set([post.source]) });
    for (const w of words) {
      const list = index.get(w);
      if (list) list.push(groups.length - 1);
      else index.set(w, [groups.length - 1]);
    }
  }
  const entries = groups.map((g): DigestEntry<T> => {
    const [lead, ...others] = [...g.members].reverse() as [T, ...T[]];
    return { lead, others, blogs: g.members.length };
  });
  entries.sort((a, b) => b.blogs - a.blogs || time(b.lead) - time(a.lead));
  return entries.slice(0, limit);
}
