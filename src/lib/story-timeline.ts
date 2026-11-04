// The timeline of a News or Environment story: when each outlet first reported it, and which words its headline changed. Pure.

export interface TimelinePost {
  link: string;
  outlet: string;
  title: string;
  date: string;
}

export interface HeadlinePart {
  text: string;
  // The word is not in the first headline.
  changed: boolean;
}

export interface TimelineEvent {
  outlet: string;
  title: string;
  link: string;
  at: number;
  // Milliseconds after the first report.
  after: number;
  parts: HeadlinePart[];
}

export interface Timeline {
  events: TimelineEvent[];
  // Where each event sits on a strip, 0 for the first report and 1 for the last.
  marks: number[];
  spanMs: number;
}

// A word, compared without case or the marks around it: "Rates," and "rates" are the same.
const key = (w: string) => w.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');

// More changed than this share of a headline's words and the headline is simply worded another way; marking nearly every word says nothing.
const MOST = 0.7;

// The headline split at spaces, each word marked when the first headline does not have it. A headline that changes most of its words
// (or is the first) is not marked at all. Words of 3 letters or fewer are never marked: they are mostly "the", "as", "in".
export function markChanges(first: string, title: string): HeadlinePart[] {
  const base = new Set(first.split(/\s+/).map(key));
  const words = title.split(/\s+/).filter(Boolean);
  const flags = words.map((w) => {
    const k = key(w);
    return k.length > 3 && !base.has(k);
  });
  const counted = words.filter((w) => key(w).length > 3).length;
  const mostly = counted > 0 && flags.filter(Boolean).length / counted > MOST;
  return words.map((text, i) => ({ text, changed: !mostly && flags[i]! }));
}

// Each outlet counts once, by its earliest post. Oldest first; a tie goes to the outlet name. Posts with no usable date are left out.
export function buildTimeline(posts: readonly TimelinePost[]): Timeline {
  const earliest = new Map<string, { post: TimelinePost; at: number }>();
  for (const post of posts) {
    const at = Date.parse(post.date);
    if (!Number.isFinite(at)) continue;
    const have = earliest.get(post.outlet);
    if (!have || at < have.at) earliest.set(post.outlet, { post, at });
  }
  const sorted = [...earliest.values()].sort((a, b) => a.at - b.at || (a.post.outlet < b.post.outlet ? -1 : 1));
  if (!sorted.length) return { events: [], marks: [], spanMs: 0 };
  const first = sorted[0]!;
  const spanMs = sorted[sorted.length - 1]!.at - first.at;
  const events = sorted.map(({ post, at }, i) => ({
    outlet: post.outlet,
    title: post.title,
    link: post.link,
    at,
    after: at - first.at,
    parts: i === 0 ? post.title.split(/\s+/).filter(Boolean).map((text) => ({ text, changed: false })) : markChanges(first.post.title, post.title),
  }));
  return { events, marks: events.map((e) => (spanMs ? e.after / spanMs : 0)), spanMs };
}

// "first", "+24 min", "+1 h 10 min", "+2 days 3 h": the time since the first report.
export function afterLabel(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return 'at the same time';
  if (minutes < 60) return `+${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 24) return rest ? `+${hours} h ${rest} min` : `+${hours} h`;
  const days = Math.floor(hours / 24);
  const h = hours % 24;
  return `+${days} day${days === 1 ? '' : 's'}${h ? ` ${h} h` : ''}`;
}

// How long the coverage took, for the strip: "7 h", "40 min", "2 days".
export function spanLabel(ms: number): string {
  return afterLabel(ms).replace(/^\+/, '').replace(/^at the same time$/, 'no time');
}
