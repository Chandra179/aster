import socialConfig from '../../data/social.json' with { type: 'json' };
// Stories by meaning, for the News and Environment views. Posts from the last two days are placed by their embedding (the
// worker makes one per post, see worker/src/news/news.ts) and posts about the same thing from different outlets form a story.
// Words are not counted, so a name every outlet uses brings nothing together unless the posts under it are about the same thing.
//
// The embedding model scores unrelated posts of one field very high (0.8 and more), so a fixed cosine cutoff would join
// everything. Instead every pair is compared with the pairs of the same window: the z-score of a pair is how many standard
// deviations above the window's average similarity it is.

export interface TrendItem {
  source: string;
  title: string;
  link: string;
  date: string;
  summary?: string;
}

export interface Trend {
  // The story's name: the headline of its most central post.
  phrase: string;
  // Different outlets that covered it.
  sources: number;
  // Its posts, newest first.
  links: string[];
}

// Two posts are linked when their pair is at least this many standard deviations above the window's average...
// (Set on 744 news posts and 14 labelled cases, 1 Nov 2026, using a grid of settings: 7 of 8 same-story cases whole
// and all 4 clear different-story cases apart, against 5 of 8 with the blog values 3 / 5 / 3. Details in docs/news-trending-design.md.)
const Z_LINK = 3.5;
// ...and each is among the other's closest posts. 5 was too few: a story of 7 posts leaves one post out of every other's 5
// closest, so the seventh outlet was dropped. A bigger number alone joins stories, which the higher Z_LINK holds back.
const NEIGHBOURS = 8;
// A story whose posts are on average less than this far above the average is cut down to its tightest posts.
const Z_AVG = 3.5;

export interface StoryOptions {
  // How many different outlets a story needs.
  minCount?: number;
  maxGroups?: number;
  zLink?: number;
  neighbours?: number;
  zAvg?: number;
  // How far back posts are taken, in hours.
  windowHours?: number;
  // The country an outlet is from. A story covered from several countries ranks a little higher than one covered from a
  // single country.
  countryOf?: (source: string) => string;
}

// A story is something outlets covered within the last two days; the feeds list little more than that. Stories are ranked
// by how recently each outlet last wrote about them (so many outlets writing now beat many outlets writing yesterday), and
// a story whose newest post is old is dropped, because news that nobody has written about for a day is not trending.
// The freshness settings came from blog data and still need validation on news snapshots.
export const NEWS_WINDOW_HOURS = 48;
const FRESH_HALF_LIFE_HOURS = 12;
const FRESH_STALE_HOURS = 36;
// Each country beyond the first adds this much to a story's score, for up to COUNTRY_BONUS_MAX extra countries.
const COUNTRY_BONUS = 0.1;
const COUNTRY_BONUS_MAX = 3;
const HOUR = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR;

export const NEWS_STORIES: StoryOptions = { minCount: 2, maxGroups: socialConfig.ranking.maxStories, windowHours: NEWS_WINDOW_HOURS };

const norm = (v: ArrayLike<number>): number => {
  let sum = 0;
  for (let i = 0; i < v.length; i++) sum += v[i]! * v[i]!;
  return Math.sqrt(sum) || 1;
};

// A vector travels as one byte per number (the unit-length vector times 127), in base64.
export function encodeVector(vector: ArrayLike<number>): string {
  const length = norm(vector);
  return btoa(String.fromCharCode(...Array.from(vector, (x) => Math.round((x / length) * 127) & 255)));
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

// Everything the grouping works out, before story names and result limits are applied.
//
// The cost is the dot product of every pair of posts: n posts of 384 numbers take about n * n / 2 * 384 multiplications, so
// 700 posts of news are 100 times the work of the 70 of a quiet week of blogs. Hence one contiguous block of unit vectors,
// no posts x posts table of results (only each post's few closest posts are kept, in a small sorted list), and exact
// statistics from running sums.
export function findStories(items: TrendItem[], vectors: ReadonlyMap<string, Int8Array>, now: number, options: StoryOptions = {}): StoryResult {
  const { minCount = 2, zLink = Z_LINK, neighbours = NEIGHBOURS, zAvg = Z_AVG, windowHours = NEWS_WINDOW_HOURS } = options;
  const windowMs = windowHours * HOUR;
  const seen = new Set<string>();
  const posts: TrendItem[] = [];
  for (const item of items) {
    if (seen.has(item.link) || !vectors.has(item.link)) continue;
    seen.add(item.link);
    const age = now - Date.parse(item.date);
    if (!Number.isFinite(age) || age < -DAY_MS || age >= windowMs) continue;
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
  const components = Map.groupBy(Array.from({ length: n }, (_, i) => i), root);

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
    if (new Set(members.map((x) => posts[x]!.source)).size < minCount) continue;
    stories.push({ members, z: average() });
  }
  return { posts, zOf, stories };
}

// The member that fits the others best.
function centre(result: StoryResult, story: Story): number {
  const fit = (a: number) => story.members.reduce((t, b) => t + result.zOf(a, b), 0);
  return story.members.reduce((w, a) => (fit(a) > fit(w) ? a : w));
}

// What a story is called: the headline of its most central post, cut to 14 words. (Headlines share the names of people and
// places ("Binance"), so a name made of the words they share would call every story about them alike.)
function nameOf(result: StoryResult, story: Story): string {
  const words = result.posts[centre(result, story)]!.title.split(/\s+/);
  return words.length > 14 ? `${words.slice(0, 14).join(' ')}…` : words.join(' ');
}

export function storyTrends(items: TrendItem[], vectors: ReadonlyMap<string, Int8Array>, now: number, options: StoryOptions = {}): Trend[] {
  const { maxGroups = 8 } = options;
  const result = findStories(items, vectors, now, options);
  const size = (s: Story) => new Set(s.members.map((m) => result.posts[m]!.source)).size;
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
    .filter((s) => quiet(s) <= FRESH_STALE_HOURS)
    .map((story) => ({ story, score: heat(story) }))
    .sort((a, b) => b.score - a.score || size(b.story) - size(a.story) || b.story.z - a.story.z)
    .slice(0, maxGroups)
    .map(({ story }) => ({
      phrase: nameOf(result, story),
      sources: size(story),
      links: story.members
        .map((m) => result.posts[m]!)
        .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
        .map((p) => p.link),
    }));
}
