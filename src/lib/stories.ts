// Trending by meaning. Posts from the last 7 days are placed by their embedding (the worker makes one per post, see
// worker/src/vectors.ts) and posts about the same thing from different blogs form a story. Words are not counted, so a
// word every blog uses ("agentic", "next") brings nothing together unless the posts under it are about the same thing.
//
// The embedding model scores unrelated posts of one field very high (0.8 and more), so a fixed cosine cutoff would join
// everything. Instead every pair is compared with the pairs of the same week: the z-score of a pair is how many standard
// deviations above the week's average similarity it is.

import { DAY, RESEARCH_VAGUE, VAGUE, WINDOW_DAYS, WORD, paperKey, phrasesOf, type Trend, type TrendItem } from './trending.ts';

// Two posts are linked when their pair is at least this many standard deviations above the week's average...
// (Checked on a week of real vectors: 3 finds the engineering stories two blogs covered, and at 3.5 and above most are
// missed. Papers need 4: at 3 five unrelated arXiv papers that all say "Large Language Models" form a group.)
export const Z_LINK = 4;
const Z_LINK_ENGINEERING = 3;
// ...and each is among the other's closest posts.
export const NEIGHBOURS = 5;
// A story whose posts are on average less than this far above the average is cut down to its tightest posts.
export const Z_AVG = 3;

export interface StoryOptions {
  // 'source' counts different blogs; 'post' counts different papers.
  unit?: 'source' | 'post';
  minCount?: number;
  maxGroups?: number;
  zLink?: number;
  neighbours?: number;
  zAvg?: number;
  extraVague?: ReadonlySet<string>;
}

export const ENGINEERING_STORIES: StoryOptions = { unit: 'source', minCount: 2, maxGroups: 5, zLink: Z_LINK_ENGINEERING };
export const RESEARCH_STORIES: StoryOptions = { unit: 'post', minCount: 5, maxGroups: 3, extraVague: RESEARCH_VAGUE };

const norm = (v: ArrayLike<number>): number => {
  let sum = 0;
  for (let i = 0; i < v.length; i++) sum += v[i]! * v[i]!;
  return Math.sqrt(sum) || 1;
};

// A vector travels as one byte per number (the unit-length vector times 127), in base64.
export function encodeVector(vector: ArrayLike<number>): string {
  const length = norm(vector);
  let text = '';
  for (let i = 0; i < vector.length; i++) text += String.fromCharCode(Math.round((vector[i]! / length) * 127) & 255);
  return btoa(text);
}

// Bytes above 127 wrap to negative numbers when stored in the Int8Array, which is what the encoder wrote.
export const decodeVector = (text: string): Int8Array => Int8Array.from(atob(text), (c) => c.charCodeAt(0));

const unitLength = (v: Int8Array): Float32Array => {
  const length = norm(v);
  return Float32Array.from(v, (x) => x / length);
};

export interface Story {
  // Indexes into the `posts` of the result.
  members: number[];
  // How far above the week's average the posts are on average (standard deviations).
  z: number;
}

export interface StoryResult {
  posts: TrendItem[];
  // z[i * posts.length + j]: how far above the week's average posts i and j are.
  z: Float32Array;
  stories: Story[];
}

// Everything the grouping works out, before names and caps. Exported for the script that tunes the settings.
export function findStories(items: TrendItem[], vectors: ReadonlyMap<string, Int8Array>, now: number, options: StoryOptions = {}): StoryResult {
  const { unit = 'source', minCount = 2, zLink = Z_LINK, neighbours = NEIGHBOURS, zAvg = Z_AVG } = options;
  const seen = new Set<string>();
  const papers = new Set<string>();
  const posts: TrendItem[] = [];
  for (const item of items) {
    if (seen.has(item.link) || !vectors.has(item.link)) continue;
    seen.add(item.link);
    const age = now - Date.parse(item.date);
    if (!Number.isFinite(age) || age < -DAY || age >= WINDOW_DAYS * DAY) continue;
    if (unit === 'post') {
      // The same paper listed in two feeds is one paper.
      const key = paperKey(item.title);
      if (!key || papers.has(key)) continue;
      papers.add(key);
    }
    posts.push(item);
  }
  const n = posts.length;
  const z = new Float32Array(n * n);
  if (n < 2) return { posts, z, stories: [] };

  const vecs = posts.map((p) => unitLength(vectors.get(p.link)!));
  const dim = vecs[0]!.length;
  let sum = 0;
  let sumSquares = 0;
  let pairs = 0;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      let dot = 0;
      const a = vecs[i]!;
      const b = vecs[j]!;
      for (let k = 0; k < dim; k++) dot += a[k]! * b[k]!;
      z[i * n + j] = z[j * n + i] = dot;
      sum += dot;
      sumSquares += dot * dot;
      pairs++;
    }
  }
  const mean = sum / pairs;
  const spread = Math.sqrt(Math.max(sumSquares / pairs - mean * mean, 0));
  if (!spread) return { posts, z: new Float32Array(n * n), stories: [] };
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) z[i * n + j] = i === j ? 0 : (z[i * n + j]! - mean) / spread;

  // Each post's closest posts.
  const closest = posts.map((_, i) => {
    const others = Array.from({ length: n }, (_, j) => j).filter((j) => j !== i);
    others.sort((a, b) => z[i * n + b]! - z[i * n + a]!);
    return new Set(others.slice(0, neighbours));
  });

  const parent = Array.from({ length: n }, (_, i) => i);
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i]!)));
  for (let i = 0; i < n; i++) {
    for (const j of closest[i]!) if (j > i && closest[j]!.has(i) && z[i * n + j]! >= zLink) parent[root(i)] = root(j);
  }
  const components = new Map<number, number[]>();
  for (let i = 0; i < n; i++) components.set(root(i), [...(components.get(root(i)) ?? []), i]);

  const stories: Story[] = [];
  for (let members of components.values()) {
    if (members.length < 2) continue;
    // A chain of near misses is not one story: drop the post that fits the others worst until the rest hang together.
    const average = () => {
      let total = 0;
      for (const a of members) for (const b of members) if (a < b) total += z[a * n + b]!;
      return total / ((members.length * (members.length - 1)) / 2);
    };
    while (members.length >= 2 && average() < zAvg) {
      const fit = (a: number) => members.reduce((t, b) => t + (a === b ? 0 : z[a * n + b]!), 0);
      const worst = members.reduce((w, a) => (fit(a) < fit(w) ? a : w));
      members = members.filter((m) => m !== worst);
    }
    if (members.length < 2) continue;
    const count = unit === 'post' ? members.length : new Set(members.map((m) => posts[m]!.source)).size;
    if (count < minCount) continue;
    stories.push({ members, z: average() });
  }
  return { posts, z, stories };
}

// A short name for a story: the phrase most of its titles share, else the title of its most central post.
function nameOf(result: StoryResult, story: Story, options: StoryOptions): string {
  const vague = options.extraVague;
  const count = new Map<string, { shown: string; titles: number; words: number }>();
  for (const m of story.members) {
    const post = result.posts[m]!;
    const ignore = new Set((post.source.toLowerCase().match(WORD) ?? []).filter((w) => w.length >= 3));
    for (const [key, shown] of phrasesOf(post.title, ignore, vague ? new Set([...VAGUE, ...vague]) : undefined)) {
      const c = count.get(key);
      if (c) c.titles++;
      else count.set(key, { shown, titles: 1, words: key.split(' ').length });
    }
  }
  const best = [...count.entries()].filter(([, c]) => c.titles >= 2).sort(([ka, a], [kb, b]) => b.titles - a.titles || b.words - a.words || (ka < kb ? -1 : 1))[0];
  if (best) return best[1].shown;
  const n = result.posts.length;
  const fit = (a: number) => story.members.reduce((t, b) => t + (a === b ? 0 : result.z[a * n + b]!), 0);
  const centre = story.members.reduce((w, a) => (fit(a) > fit(w) ? a : w));
  const words = result.posts[centre]!.title.split(/\s+/);
  return words.length > 6 ? `${words.slice(0, 6).join(' ')}…` : words.join(' ');
}

export function storyTrends(items: TrendItem[], vectors: ReadonlyMap<string, Int8Array>, now: number, options: StoryOptions = {}): Trend[] {
  const { unit = 'source', maxGroups = 5 } = options;
  const result = findStories(items, vectors, now, options);
  const size = (s: Story) => (unit === 'post' ? s.members.length : new Set(s.members.map((m) => result.posts[m]!.source)).size);
  return result.stories
    .sort((a, b) => size(b) - size(a) || b.z - a.z)
    .slice(0, maxGroups)
    .map((story) => ({
      phrase: nameOf(result, story, options),
      sources: size(story),
      links: story.members
        .map((m) => result.posts[m]!)
        .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
        .map((p) => p.link),
    }));
}
