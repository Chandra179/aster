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
  // 'source' counts different blogs (or outlets, for news); 'post' counts different papers.
  unit?: 'source' | 'post';
  minCount?: number;
  maxGroups?: number;
  zLink?: number;
  neighbours?: number;
  zAvg?: number;
  extraVague?: ReadonlySet<string>;
  // How far back posts are taken, in hours. Default: the 7 days of Trending.
  windowHours?: number;
  // What a story is called: the phrase most of its titles share (blogs), or the headline of its most central post (news).
  name?: 'phrase' | 'headline';
  // 'size' puts the story with the most blogs first; 'fresh' counts each outlet by how recently it last wrote about the
  // story (so many outlets writing now beat many outlets writing yesterday), and drops a story whose newest post is old,
  // because news that nobody has written about for a day is not trending.
  rank?: 'size' | 'fresh';
  // The country an outlet is from. With 'fresh', a story covered from several countries ranks a little higher than one
  // covered from a single country.
  countryOf?: (source: string) => string;
}

// News is a story that outlets covered within the last two days; the feeds list little more than that. These settings are
// NOT tuned yet: they are the engineering ones, to be replaced from a week of real news vectors
// (scripts/stories-now.ts --news, see docs/news-trending-design.md).
export const NEWS_WINDOW_HOURS = 48;
export const FRESH_HALF_LIFE_HOURS = 12;
export const FRESH_STALE_HOURS = 36;
// Each country beyond the first adds this much to a story's score, for up to COUNTRY_BONUS_MAX extra countries.
export const COUNTRY_BONUS = 0.1;
const COUNTRY_BONUS_MAX = 3;
const HOUR = 60 * 60 * 1000;

export const ENGINEERING_STORIES: StoryOptions = { unit: 'source', minCount: 2, maxGroups: 5, zLink: Z_LINK_ENGINEERING };
export const RESEARCH_STORIES: StoryOptions = { unit: 'post', minCount: 5, maxGroups: 3, extraVague: RESEARCH_VAGUE };
export const NEWS_STORIES: StoryOptions = { unit: 'source', minCount: 2, maxGroups: 8, zLink: Z_LINK_ENGINEERING, windowHours: NEWS_WINDOW_HOURS, name: 'headline', rank: 'fresh' };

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

export interface Story {
  // Indexes into the `posts` of the result.
  members: number[];
  // How far above the week's average the posts are on average (standard deviations).
  z: number;
}

export interface StoryResult {
  posts: TrendItem[];
  // How far above the window's average posts i and j are (0 for i = j). Worked out when asked, so nothing the size of
  // posts x posts is kept.
  zOf(i: number, j: number): number;
  stories: Story[];
}

// Everything the grouping works out, before names and caps. Exported for the script that tunes the settings.
//
// The cost is the dot product of every pair of posts: n posts of 384 numbers take about n * n / 2 * 384 multiplications, so
// 700 posts of news are 100 times the work of the 70 of a quiet week of blogs. Hence one contiguous block of unit vectors,
// no posts x posts table of results (only each post's few closest posts are kept, in a small sorted list), and exact
// statistics from running sums.
export function findStories(items: TrendItem[], vectors: ReadonlyMap<string, Int8Array>, now: number, options: StoryOptions = {}): StoryResult {
  const { unit = 'source', minCount = 2, zLink = Z_LINK, neighbours = NEIGHBOURS, zAvg = Z_AVG, windowHours = WINDOW_DAYS * 24 } = options;
  const windowMs = windowHours * HOUR;
  const seen = new Set<string>();
  const papers = new Set<string>();
  const posts: TrendItem[] = [];
  for (const item of items) {
    if (seen.has(item.link) || !vectors.has(item.link)) continue;
    seen.add(item.link);
    const age = now - Date.parse(item.date);
    if (!Number.isFinite(age) || age < -DAY || age >= windowMs) continue;
    if (unit === 'post') {
      // The same paper listed in two feeds is one paper.
      const key = paperKey(item.title);
      if (!key || papers.has(key)) continue;
      papers.add(key);
    }
    posts.push(item);
  }
  const n = posts.length;
  const none = (): StoryResult => ({ posts, zOf: () => 0, stories: [] });
  if (n < 2) return none();

  const dim = vectors.get(posts[0]!.link)!.length;
  const block = new Float32Array(n * dim);
  posts.forEach((p, i) => {
    const v = vectors.get(p.link)!;
    const length = norm(v);
    for (let k = 0; k < dim; k++) block[i * dim + k] = v[k]! / length;
  });
  const dot = (i: number, j: number): number => {
    const a = i * dim;
    const b = j * dim;
    let d0 = 0;
    let d1 = 0;
    let d2 = 0;
    let d3 = 0;
    let k = 0;
    for (; k + 3 < dim; k += 4) {
      d0 += block[a + k]! * block[b + k]!;
      d1 += block[a + k + 1]! * block[b + k + 1]!;
      d2 += block[a + k + 2]! * block[b + k + 2]!;
      d3 += block[a + k + 3]! * block[b + k + 3]!;
    }
    for (; k < dim; k++) d0 += block[a + k]! * block[b + k]!;
    return d0 + d1 + d2 + d3;
  };

  // Every pair once: the running sums give the week's mean and spread, and each post keeps its `neighbours` highest
  // similarities (best first) in a small sorted list.
  const K = Math.min(neighbours, n - 1);
  const bestDot = new Float32Array(n * K).fill(-Infinity);
  const bestWith = new Int32Array(n * K).fill(-1);
  const keep = (i: number, j: number, d: number) => {
    const at = i * K;
    if (d <= bestDot[at + K - 1]!) return;
    let p = K - 1;
    while (p > 0 && bestDot[at + p - 1]! < d) {
      bestDot[at + p] = bestDot[at + p - 1]!;
      bestWith[at + p] = bestWith[at + p - 1]!;
      p--;
    }
    bestDot[at + p] = d;
    bestWith[at + p] = j;
  };
  let sum = 0;
  let sumSquares = 0;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const d = dot(i, j);
      sum += d;
      sumSquares += d * d;
      keep(i, j, d);
      keep(j, i, d);
    }
  }
  const pairs = (n * (n - 1)) / 2;
  const mean = sum / pairs;
  const spread = Math.sqrt(Math.max(sumSquares / pairs - mean * mean, 0));
  if (!spread) return none();
  const zOf = (i: number, j: number) => (i === j ? 0 : (dot(i, j) - mean) / spread);

  const isClosest = (i: number, j: number) => {
    for (let p = 0; p < K; p++) if (bestWith[i * K + p] === j) return true;
    return false;
  };
  const parent = Array.from({ length: n }, (_, i) => i);
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i]!)));
  for (let i = 0; i < n; i++) {
    for (let p = 0; p < K; p++) {
      const j = bestWith[i * K + p]!;
      if (j > i && isClosest(j, i) && (bestDot[i * K + p]! - mean) / spread >= zLink) parent[root(i)] = root(j);
    }
  }
  const components = new Map<number, number[]>();
  for (let i = 0; i < n; i++) components.set(root(i), [...(components.get(root(i)) ?? []), i]);

  const stories: Story[] = [];
  for (const component of components.values()) {
    if (component.length < 2) continue;
    // The pairs inside one component, worked out once.
    const m = component.length;
    const pair = new Float32Array(m * m);
    for (let a = 0; a < m; a++) for (let b = a + 1; b < m; b++) pair[a * m + b] = pair[b * m + a] = zOf(component[a]!, component[b]!);
    let alive = Array.from({ length: m }, (_, a) => a);
    // A chain of near misses is not one story: drop the post that fits the others worst until the rest hang together.
    const average = () => {
      let total = 0;
      for (const a of alive) for (const b of alive) if (a < b) total += pair[a * m + b]!;
      return total / ((alive.length * (alive.length - 1)) / 2);
    };
    while (alive.length >= 2 && average() < zAvg) {
      const fit = (a: number) => alive.reduce((t, b) => t + pair[a * m + b]!, 0);
      const worst = alive.reduce((w, a) => (fit(a) < fit(w) ? a : w));
      alive = alive.filter((a) => a !== worst);
    }
    if (alive.length < 2) continue;
    const members = alive.map((a) => component[a]!);
    const count = unit === 'post' ? members.length : new Set(members.map((x) => posts[x]!.source)).size;
    if (count < minCount) continue;
    stories.push({ members, z: average() });
  }
  return { posts, zOf, stories };
}

// The member that fits the others best.
function centre(result: StoryResult, story: Story): number {
  const fit = (a: number) => story.members.reduce((t, b) => t + result.zOf(a, b), 0);
  return story.members.reduce((w, a) => (fit(a) > fit(w) ? a : w));
}

// A short name for a story: the phrase most of its titles share, else the title of its most central post.
function nameOf(result: StoryResult, story: Story, options: StoryOptions): string {
  const vague = options.extraVague;
  const count = new Map<string, { shown: string; titles: number; words: number }>();
  if (options.name !== 'headline') {
    for (const m of story.members) {
      const post = result.posts[m]!;
      const ignore = new Set((post.source.toLowerCase().match(WORD) ?? []).filter((w) => w.length >= 3));
      for (const [key, shown] of phrasesOf(post.title, ignore, vague ? new Set([...VAGUE, ...vague]) : undefined)) {
        const c = count.get(key);
        if (c) c.titles++;
        else count.set(key, { shown, titles: 1, words: key.split(' ').length });
      }
    }
  }
  const best = [...count.entries()].filter(([, c]) => c.titles >= 2).sort(([ka, a], [kb, b]) => b.titles - a.titles || b.words - a.words || (ka < kb ? -1 : 1))[0];
  if (best) return best[1].shown;
  // News headlines share the names of people and places ("Binance"), which would name every story about them alike, so
  // a headline story is called by one real headline; it may be a little longer than a phrase.
  const limit = options.name === 'headline' ? 14 : 6;
  const words = result.posts[centre(result, story)]!.title.split(/\s+/);
  return words.length > limit ? `${words.slice(0, limit).join(' ')}…` : words.join(' ');
}

export function storyTrends(items: TrendItem[], vectors: ReadonlyMap<string, Int8Array>, now: number, options: StoryOptions = {}): Trend[] {
  const { unit = 'source', maxGroups = 5, rank = 'size' } = options;
  const result = findStories(items, vectors, now, options);
  const size = (s: Story) => (unit === 'post' ? s.members.length : new Set(s.members.map((m) => result.posts[m]!.source)).size);
  // Hours since the story's newest post, for dropping stories nobody has written about lately.
  const quiet = (s: Story) => Math.max(0, (now - Math.max(...s.members.map((m) => Date.parse(result.posts[m]!.date)))) / HOUR);
  // Each outlet counts once, by its newest post on the story, halving every FRESH_HALF_LIFE_HOURS.
  const heat = (s: Story) => {
    const newest = new Map<string, number>();
    for (const m of s.members) {
      const post = result.posts[m]!;
      newest.set(post.source, Math.max(newest.get(post.source) ?? 0, Date.parse(post.date)));
    }
    let sum = 0;
    for (const at of newest.values()) sum += 0.5 ** (Math.max(0, now - at) / HOUR / FRESH_HALF_LIFE_HOURS);
    const countries = options.countryOf ? new Set([...newest.keys()].map(options.countryOf)).size : 1;
    return sum * (1 + COUNTRY_BONUS * Math.min(countries - 1, COUNTRY_BONUS_MAX));
  };
  return result.stories
    .filter((s) => rank !== 'fresh' || quiet(s) <= FRESH_STALE_HOURS)
    .map((story) => ({ story, score: rank === 'fresh' ? heat(story) : size(story) }))
    .sort((a, b) => b.score - a.score || size(b.story) - size(a.story) || b.story.z - a.story.z)
    .slice(0, maxGroups)
    .map(({ story }) => ({
      phrase: nameOf(result, story, options),
      sources: size(story),
      links: story.members
        .map((m) => result.posts[m]!)
        .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
        .map((p) => p.link),
    }));
}
