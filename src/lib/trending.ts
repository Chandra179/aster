// What several blogs are writing about this week. Phrases of one to three words are taken from post titles and summaries
// and counted by how many different blogs used them in the last 7 days, against the 3 weeks before. Counting blogs, not
// posts, keeps one busy blog from making a topic trend. Each phrase is then tested with Dunning's log-likelihood ratio (G²)
// on the share of active blogs that used it this week against the share of active blog-weeks that used it before, so a
// quiet or busy week moves every phrase alike and a 2-to-3 wobble is not mistaken for a rise. Words that are always
// common ("AI", "agents") have the same share in both and never pass.

export const DAY = 24 * 60 * 60 * 1000;
export const WINDOW_DAYS = 7;
// A phrase needs this many different blogs in the last 7 days.
export const MIN_SOURCES = 3;
// The weeks before the last 7 days that make the baseline.
export const BASELINE_WEEKS = 3;
// G² above this is a rise that chance explains less than 1 time in 100 (chi-square, 1 degree of freedom).
export const CRITICAL = 6.63;
export const MAX_PHRASES = 5;
// This week's share of blogs must be at least this many times the share before. G² says a rise is real; this says it is big
// enough to be news, which keeps out words that are only a little more common than usual.
export const MIN_LIFT = 3;
// Two phrases are one story when their posts overlap by at least this share of all the posts either has. (Not the share of
// the smaller one: a big generic phrase would then swallow every topic whose posts it happens to contain.)
const SAME_STORY = 0.4;
// A single word must be written with a capital (a name or an acronym: "Valkey", "MCP") in at least this share of its
// mid-sentence uses in summaries; "learning" and "process" are almost always lowercase.
const NAMED_SHARE = 0.5;

export interface TrendItem {
  source: string;
  title: string;
  link: string;
  date: string;
  summary?: string;
}

export interface Trend {
  phrase: string;
  // Different blogs that used it in the last 7 days.
  sources: number;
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
const VAGUE = new Set(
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

const ALIAS_TARGETS = new Set(ALIASES.map(([, to]) => to));

// Where a phrase cannot continue: punctuation ends a clause, so words either side of it are not neighbours.
const CLAUSE = /[.,;:!?()[\]{}"“”‘’|–—\n]+/;
const WORD = /[\p{L}\p{N}]+/gu;

const isNumber = (w: string) => /^\d+$/.test(w);

// The phrases of one post, lowercased, each with the spelling it had where it first appeared.
function phrasesOf(text: string, ignore: Set<string>): Map<string, string> {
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
        if (length === 1 && (first.length < 3 || VAGUE.has(first))) continue;
        const slice = words.slice(start, start + length);
        if (slice.some((w) => ignore.has(w))) continue;
        const key = slice.join(' ');
        if (!found.has(key)) found.set(key, shown.slice(start, start + length).join(' '));
      }
    }
  }
  return found;
}

// Counts, for each word, how often it is written with a capital and how often without, where a capital is not just the start
// of a sentence: [capitalised, plain].
function tallyCasing(text: string, tally: Map<string, [number, number]>) {
  for (const clause of text.split(CLAUSE)) {
    const shown = clause.match(WORD) ?? [];
    for (let i = 1; i < shown.length; i++) {
      const word = shown[i]!;
      const lower = word.toLowerCase();
      if (isNumber(lower) || lower.length < 2) continue;
      const entry = tally.get(lower) ?? [0, 0];
      entry[word === lower ? 1 : 0]++;
      tally.set(lower, entry);
    }
  }
}

// Phrases of several words and spellings from ALIASES are taken as they are. A single word with no evidence is given the
// benefit of the doubt.
function isNamed(key: string, tally: Map<string, [number, number]>): boolean {
  if (key.includes(' ') || ALIAS_TARGETS.has(key)) return true;
  const [capital, plain] = tally.get(key) ?? [0, 0];
  return capital + plain === 0 || capital / (capital + plain) >= NAMED_SHARE;
}

interface Counts {
  shown: string;
  // Blogs that used the phrase in the last 7 days.
  recent: Set<string>;
  // "blog|week" pairs that used it in the weeks before.
  prior: Set<string>;
  links: Map<string, number>;
  // Posts whose title (not just the summary) has the phrase: a phrase people put in headlines is the better name.
  titled: number;
}

// Dunning's G² for the 2x2 table [[a, n1 - a], [c, n2 - c]]: how unlikely it is that this week and the baseline use the
// phrase at the same rate. 0 when they do.
export function logLikelihood(a: number, n1: number, c: number, n2: number): number {
  const total = n1 + n2;
  const used = a + c;
  const cells: [number, number, number][] = [
    [a, n1, used],
    [n1 - a, n1, total - used],
    [c, n2, used],
    [n2 - c, n2, total - used],
  ];
  let g = 0;
  for (const [observed, row, column] of cells) if (observed > 0) g += observed * Math.log((observed * total) / (row * column));
  return 2 * g;
}

export function trendingPhrases(items: TrendItem[], now: number): Trend[] {
  const counts = new Map<string, Counts>();
  const names = new Map<string, Set<string>>();
  const seen = new Set<string>();
  const casing = new Map<string, [number, number]>();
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
    const slot = period === 'recent' ? item.source : `${item.source}|${Math.floor(age / (WINDOW_DAYS * DAY))}`;
    (period === 'recent' ? activeRecent : activePrior).add(slot);
    // A blog's own name does not count as news in its own posts ("Stripe" on Stripe's blog).
    if (!names.has(item.source)) names.set(item.source, new Set((item.source.toLowerCase().match(WORD) ?? []).filter((w) => w.length >= 3)));
    const ignore = names.get(item.source)!;
    if (item.summary) tallyCasing(item.summary, casing);
    const inTitle = phrasesOf(item.title, ignore);
    for (const [key, shown] of phrasesOf(`${item.title}. ${item.summary ?? ''}`, ignore)) {
      let c = counts.get(key);
      if (!c) counts.set(key, (c = { shown: inTitle.get(key) ?? shown, recent: new Set(), prior: new Set(), links: new Map(), titled: 0 }));
      c[period].add(slot);
      if (period === 'recent') {
        c.links.set(item.link, at);
        if (inTitle.has(key)) c.titled++;
      }
    }
  }

  // Without a baseline nothing can be called a rise.
  const ranked = activePrior.size
    ? [...counts.entries()]
        .map(([key, c]) => {
          const recent = c.recent.size;
          const rising = recent * activePrior.size > c.prior.size * activeRecent.size;
          const lift = recent / activeRecent.size / ((c.prior.size + 0.5) / (activePrior.size + 1));
          const score = recent >= MIN_SOURCES && rising && lift >= MIN_LIFT && isNamed(key, casing) ? logLikelihood(recent, activeRecent.size, c.prior.size, activePrior.size) : 0;
          return { key, c, recent, score };
        })
        .filter((r) => r.score >= CRITICAL)
        // Best first; for equal scores the one used in more titles, then the shorter, which is the name itself ("valkey" over "valkey arrives").
        .sort((a, b) => b.score - a.score || b.c.titled - a.c.titled || a.key.length - b.key.length || (a.key < b.key ? -1 : 1))
    : [];

  // Phrases that come from the same posts ("zig", "compiler" and "zig compiler" in three posts about one compiler) are one
  // story: the best-ranked names the group and the group lists all their posts and blogs.
  const groups: { phrase: string; links: Map<string, number>; sources: Set<string> }[] = [];
  for (const r of ranked) {
    const same = groups.find((g) => {
      let both = 0;
      for (const link of r.c.links.keys()) if (g.links.has(link)) both++;
      return both / (r.c.links.size + g.links.size - both) >= SAME_STORY;
    });
    if (same) {
      for (const [link, at] of r.c.links) same.links.set(link, at);
      for (const source of r.c.recent) same.sources.add(source);
    } else if (groups.length < MAX_PHRASES) {
      groups.push({ phrase: r.c.shown, links: new Map(r.c.links), sources: new Set(r.c.recent) });
    }
  }
  return groups.map((g) => ({
    phrase: g.phrase,
    sources: g.sources.size,
    links: [...g.links.entries()].sort((a, b) => b[1] - a[1]).map(([link]) => link),
  }));
}
