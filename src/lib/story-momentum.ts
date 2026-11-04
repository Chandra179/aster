// Whether a News or Environment story is gaining outlets, for the Rising badge and the small growth line on its card. Pure.

export interface FirstReport {
  outlet: string;
  at: number;
}

// Each outlet counts once, by its earliest post, oldest first (a tie goes to the outlet name). Posts with no usable date are left out.
export function firstReports(posts: readonly { outlet: string; date: string }[]): FirstReport[] {
  const earliest = new Map<string, number>();
  for (const { outlet, date } of posts) {
    const at = Date.parse(date);
    if (!Number.isFinite(at)) continue;
    const have = earliest.get(outlet);
    if (have === undefined || at < have) earliest.set(outlet, at);
  }
  return [...earliest].map(([outlet, at]) => ({ outlet, at })).sort((a, b) => a.at - b.at || (a.outlet < b.outlet ? -1 : 1));
}

// How far back "rising" looks. The same three hours that mark a story NEW, and longer than one lap of the feeds, so a story that
// grew while its feeds waited their turn still shows it.
export const RISING_WINDOW_MS = 3 * 60 * 60 * 1000;

export interface Momentum {
  rising: boolean;
  // Outlets whose first report came inside the window, and those before it.
  gained: number;
  before: number;
  total: number;
}

// Whether a story is gaining outlets. `events` are an outlet's first report each (firstReports). A story is rising when it gained
// at least 2 outlets in the window and either gained at least half as many as it had before, or is a new story (nothing before the
// window) that has 3 or more outlets. A story with 2 outlets that just started is new, not rising.
export function momentum(events: readonly { at: number }[], now: number, windowMs: number = RISING_WINDOW_MS): Momentum {
  const seen = events.filter((e) => e.at <= now);
  const gained = seen.filter((e) => now - e.at <= windowMs).length;
  const total = seen.length;
  const before = total - gained;
  const rising = total >= 2 && gained >= 2 && (before === 0 ? total >= 3 : gained * 2 >= before);
  return { rising, gained, before, total };
}

// Points for a small line of how many outlets had reported over time, each from 0 to 1: x is the time from the first report to now,
// y the share of the outlets so far. It ends at "now" with all of them.
export function growthPoints(events: readonly { at: number }[], now: number): [number, number][] {
  const seen = events.filter((e) => e.at <= now).sort((a, b) => a.at - b.at);
  if (!seen.length) return [];
  const start = seen[0]!.at;
  const span = Math.max(now - start, 1);
  const points: [number, number][] = seen.map((e, i) => [(e.at - start) / span, (i + 1) / seen.length]);
  points.push([1, 1]);
  return points;
}
