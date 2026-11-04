// The digest's rules, with no DOM and no Node-only APIs: which period an item covers, what the settings may hold, and how posts are picked.

export type Cadence = 'daily' | 'weekly';

export interface DigestSettings {
  cadence: Cadence;
  words: boolean;
  news: boolean;
  environment: boolean;
  invention: boolean;
  // The weekly research briefing, in a weekly digest only (it is written once a week).
  briefing: boolean;
}

export const DEFAULT_SETTINGS: DigestSettings = { cadence: 'daily', words: true, news: true, environment: false, invention: false, briefing: false };

// The most posts a section lists, and how many matching posts of followed words one item lists.
export const WORD_POSTS = 15;
export const LANE_POSTS = 5;

const DAY = 86_400_000;
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export interface Period {
  // Posts dated from `start` (included) to `end` (not included), in ms since epoch.
  start: number;
  end: number;
  // The same for every request in the period: an item's guid, so a reader shows it once.
  key: string;
  label: string;
}

const dayStart = (ms: number) => Math.floor(ms / DAY) * DAY;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const shortDate = (ms: number) => `${new Date(ms).getUTCDate()} ${MONTHS[new Date(ms).getUTCMonth()]}`;

// The last whole period, in UTC: yesterday for a daily digest, the Monday-to-Sunday week before this one for a weekly digest. A
// period that has ended never changes, so the item stays the same however often a reader asks.
export function digestPeriod(cadence: Cadence, now: number): Period {
  const today = dayStart(now);
  if (cadence === 'daily') {
    const start = today - DAY;
    return { start, end: today, key: `d-${isoDay(start)}`, label: `${DAYS[new Date(start).getUTCDay()]} ${shortDate(start)}` };
  }
  const sinceMonday = (new Date(today).getUTCDay() + 6) % 7;
  const end = today - sinceMonday * DAY;
  const start = end - 7 * DAY;
  return { start, end, key: `w-${isoDay(start)}`, label: `${shortDate(start)} – ${shortDate(end - DAY)}` };
}

// The settings a request may set. Anything that is not a field is ignored; a field of the wrong type is an error (null).
export function parseSettings(body: unknown, current: DigestSettings = DEFAULT_SETTINGS): DigestSettings | null {
  const b = (body ?? {}) as Record<string, unknown>;
  const next = { ...current };
  if (b.cadence !== undefined) {
    if (b.cadence !== 'daily' && b.cadence !== 'weekly') return null;
    next.cadence = b.cadence;
  }
  for (const k of ['words', 'news', 'environment', 'invention', 'briefing'] as const) {
    if (b[k] === undefined) continue;
    if (typeof b[k] !== 'boolean') return null;
    next[k] = b[k] as boolean;
  }
  return next;
}

// The lanes a digest lists, in order. The site keeps only four days of news, so a weekly digest has no lanes.
export function lanesOf(s: DigestSettings): ('news' | 'environment' | 'invention')[] {
  if (s.cadence === 'weekly') return [];
  return (['news', 'environment', 'invention'] as const).filter((l) => s[l]);
}

// Up to `n` posts, newest first, taking one outlet at a time so a busy outlet does not fill the list. Posts must be newest first.
export function pickSpread<T extends { source: string }>(posts: readonly T[], n: number): T[] {
  const byOutlet = new Map<string, T[]>();
  for (const p of posts) (byOutlet.get(p.source) ?? byOutlet.set(p.source, []).get(p.source)!).push(p);
  const out: T[] = [];
  for (let round = 0; out.length < n; round++) {
    const row = [...byOutlet.values()].flatMap((list) => (list[round] ? [list[round]!] : []));
    if (!row.length) break;
    out.push(...row.slice(0, n - out.length));
  }
  // Back in the order they came in, which is newest first.
  const rank = new Map(posts.map((p, i) => [p, i]));
  return out.sort((a, b) => rank.get(a)! - rank.get(b)!);
}
