// What several blogs are writing about this week. Phrases of one to three words are taken from post titles and counted by
// how many different blogs used them in the last 7 days, against the 3 weeks before. Counting blogs, not posts, keeps one
// busy blog from making a topic trend. A phrase trends when at least 2 blogs used it and its share of active blogs is at
// least 3 times the share before, so words that are always common ("AI", "agents") never pass.

export const DAY = 24 * 60 * 60 * 1000;
export const WINDOW_DAYS = 7;
// A phrase needs this many different blogs in the last 7 days.
export const MIN_SOURCES = 2;
// The weeks before the last 7 days that make the baseline.
export const BASELINE_WEEKS = 3;
export const MAX_PHRASES = 5;
// This week's share of blogs must be at least this many times the share before.
export const MIN_LIFT = 3;
// Two phrases are one story when their posts overlap by at least this share of all the posts either has. (Not the share of
// the smaller one: a big generic phrase would then swallow every topic whose posts it happens to contain.)
const SAME_STORY = 0.4;

export interface TrendItem {
  source: string;
  title: string;
  link: string;
  date: string;
  summary?: string;
}

export interface Trend {
  phrase: string;
  // Different blogs (or papers, with `unit: 'post'`) that used it in the last 7 days.
  sources: number;
  // Different blogs (or papers) that used it in the 3 weeks before: what "up from N" says. Story groups (stories.ts) have none.
  before?: number;
  // The posts of the last 7 days that contain it, newest first.
  links: string[];
}

// Function words and the filler of engineering blog titles. A phrase never starts or ends with one of these.
const STOP = new Set(
  (
    'a about above across after again against all also am an and any are as at be because been before being below between both but by ' +
    'can could did do does doing down during each few for from further had has have having he her here hers him his how i if in into is it its ' +
    'just me more most my no nor not now of off on once only or other our out over own same she should so some such than that the their them ' +
    'then there these they this those through to too under until up us very was we were what when where which while who whom why will with would you your ' +
    'introducing announcing announced announcement lessons learned lesson building built build using use used new newly update updates part ' +
    'case study guide tips review deep dive journey story inside look behind scenes today first second way ways make making made get getting ' +
    'one two three need needs want like will want show shows see sees engineering blog research team teams tech technology technologies ' +
    'at-scale scale scaling work working works year years week weeks day days month months many much really actually over under best better ' +
    'else something anything everything approach towards toward without within via vs versus per its our yours every each ever never always ' +
    'january february march april may june july august september october november december monday tuesday wednesday thursday friday saturday sunday'
  ).split(' '),
);

// Real words that say nothing alone ("open" and "source" in "open source"). They may sit inside a longer phrase.
export const VAGUE = new Set(
  (
    'launching launch launches launched release released releases post posts available open source access model models data system systems ' +
    'code software tool tools platform performance security developer developers design help helps real time service services product products ' +
    'application applications cloud project projects feature features support improve improving improved faster simple simpler easy easier ' +
    'high large small big full end team company companies customers customer users user users business enterprise'
  ).split(' '),
);

// Spellings that mean the same thing, so they count together.
const ALIASES: [RegExp, string][] = [
  [/\bmodel context protocol\b/gi, 'mcp'],
  [/\bpostgresql\b/gi, 'postgres'],
  [/\bllms\b/gi, 'llm'],
  [/\bagents\b/gi, 'agent'],
  [/\bk8s\b/gi, 'kubernetes'],
];

// Where a phrase cannot continue: punctuation ends a clause, so words either side of it are not neighbours.
const CLAUSE = /[.,;:!?()[\]{}"“”‘’|–—\n]+/;
export const WORD = /[\p{L}\p{N}]+/gu;

const isNumber = (w: string) => /^\d+$/.test(w);

// What is counted, and how strict to be. The defaults suit engineering blogs; research sources (arXiv, JMLR) are one feed
// with hundreds of papers, so they count papers, need more of them, and show fewer chips.
export interface TrendOptions {
  // 'source' counts different blogs; 'post' counts different posts (a paper cross-listed in two feeds counts once).
  unit?: 'source' | 'post';
  minCount?: number;
  minLift?: number;
  maxPhrases?: number;
  // More single words that say nothing alone. They may still sit inside a longer phrase.
  extraVague?: ReadonlySet<string>;
}

// Single words that open nearly every paper title, for research Trending.
export const RESEARCH_VAGUE = new Set(
  (
    'learning world web report paper papers study approach method methods framework analysis novel large language neural ' +
    'network networks deep training evaluation benchmark benchmarks task tasks results towards via efficient improving ' +
    'toward unified general generalization scalable robust optimal understanding'
  ).split(' '),
);

export const RESEARCH_TRENDING: TrendOptions = { unit: 'post', minCount: 5, minLift: 3, maxPhrases: 3, extraVague: RESEARCH_VAGUE };

export const paperKey = (title: string) => (title.toLowerCase().match(WORD) ?? []).join(' ');

// The phrases of one post, lowercased, each with the spelling it had where it first appeared.
export function phrasesOf(text: string, ignore: Set<string>, vague: ReadonlySet<string> = VAGUE): Map<string, string> {
  const found = new Map<string, string>();
  let clean = text;
  for (const [pattern, to] of ALIASES) clean = clean.replace(pattern, to);
  for (const clause of clean.split(CLAUSE)) {
    const shown = clause.match(WORD) ?? [];
    const words = shown.map((w) => w.toLowerCase());
    for (let start = 0; start < words.length; start++) {
      for (let length = 1; length <= 3 && start + length <= words.length; length++) {
        const first = words[start]!;
        const last = words[start + length - 1]!;
        if (STOP.has(first) || STOP.has(last) || isNumber(first)) continue;
        // A single word must be a real word, not "5" or "of"; longer phrases may end in a version number ("gpt 5").
        if (length === 1 && (first.length < 3 || vague.has(first))) continue;
        const slice = words.slice(start, start + length);
        if (slice.some((w) => ignore.has(w))) continue;
        const key = slice.join(' ');
        if (!found.has(key)) found.set(key, shown.slice(start, start + length).join(' '));
      }
    }
  }
  return found;
}

interface Counts {
  shown: string;
  // Blogs that used the phrase in the last 7 days.
  recent: Set<string>;
  // "blog|week" pairs that used it in the weeks before.
  prior: Set<string>;
  // Who used it before, whatever the week.
  before: Set<string>;
  links: Map<string, number>;
}

export function trendingPhrases(items: TrendItem[], now: number, options: TrendOptions = {}): Trend[] {
  const { unit = 'source', minCount = MIN_SOURCES, minLift = MIN_LIFT, maxPhrases = MAX_PHRASES } = options;
  const vague = options.extraVague ? new Set([...VAGUE, ...options.extraVague]) : VAGUE;
  const counts = new Map<string, Counts>();
  const names = new Map<string, Set<string>>();
  const seen = new Set<string>();
  // Blogs that posted this week, and blog-weeks that posted before: what the shares are taken of.
  const activeRecent = new Set<string>();
  const activePrior = new Set<string>();
  for (const item of items) {
    if (seen.has(item.link)) continue;
    seen.add(item.link);
    const at = Date.parse(item.date);
    if (!Number.isFinite(at)) continue;
    const age = now - at;
    // A little in the future is allowed for clock differences between a blog and the reader.
    if (age < -DAY || age >= (1 + BASELINE_WEEKS) * WINDOW_DAYS * DAY) continue;
    const period = age < WINDOW_DAYS * DAY ? 'recent' : 'prior';
    const who = unit === 'post' ? paperKey(item.title) : item.source;
    if (unit === 'post' && !who) continue;
    const slot = period === 'recent' ? who : `${who}|${Math.floor(age / (WINDOW_DAYS * DAY))}`;
    (period === 'recent' ? activeRecent : activePrior).add(slot);
    // A blog's own name does not count as news in its own posts ("Stripe" on Stripe's blog).
    if (!names.has(item.source)) names.set(item.source, new Set((item.source.toLowerCase().match(WORD) ?? []).filter((w) => w.length >= 3)));
    const ignore = names.get(item.source)!;
    for (const [key, shown] of phrasesOf(item.title, ignore, vague)) {
      let c = counts.get(key);
      if (!c) counts.set(key, (c = { shown, recent: new Set(), prior: new Set(), before: new Set(), links: new Map() }));
      c[period].add(slot);
      if (period === 'prior') c.before.add(who);
      if (period === 'recent') c.links.set(item.link, at);
    }
  }

  // Without a baseline nothing can be called a rise.
  const ranked = activePrior.size
    ? [...counts.entries()]
        .map(([key, c]) => {
          const recent = c.recent.size;
          const rising = recent * activePrior.size > c.prior.size * activeRecent.size;
          const lift = recent / activeRecent.size / ((c.prior.size + 0.5) / (activePrior.size + 1));
          return { key, c, recent, lift, ok: recent >= minCount && rising && lift >= minLift };
        })
        .filter((r) => r.ok)
        // Most blogs first, then the biggest jump, then the shorter phrase, which is the name itself ("valkey" over "valkey arrives").
        .sort((a, b) => b.recent - a.recent || b.lift - a.lift || a.key.length - b.key.length || (a.key < b.key ? -1 : 1))
    : [];

  // Phrases that come from the same posts ("zig", "compiler" and "zig compiler" in three posts about one compiler) are one
  // story: the best-ranked names the group and the group lists all their posts and blogs.
  const groups: { phrase: string; before: number; links: Map<string, number>; sources: Set<string> }[] = [];
  for (const r of ranked) {
    const same = groups.find((g) => {
      let both = 0;
      for (const link of r.c.links.keys()) if (g.links.has(link)) both++;
      return both / (r.c.links.size + g.links.size - both) >= SAME_STORY;
    });
    if (same) {
      for (const [link, at] of r.c.links) same.links.set(link, at);
      for (const source of r.c.recent) same.sources.add(source);
    } else if (groups.length < maxPhrases) {
      groups.push({ phrase: r.c.shown, before: r.c.before.size, links: new Map(r.c.links), sources: new Set(r.c.recent) });
    }
  }
  return groups.map((g) => ({
    phrase: g.phrase,
    sources: g.sources.size,
    before: g.before,
    links: [...g.links.entries()].sort((a, b) => b[1] - a[1]).map(([link]) => link),
  }));
}
