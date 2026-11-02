import type { StorageLike } from './read-state.ts';

// When the visitor was last here, kept in localStorage, so the "New" tab can show what appeared since then.
export const VISIT_KEY = 'reads:visit:v1';
// A reload or a quick return is the same visit; only a gap this long makes the earlier visit the one to compare with.
export const AWAY_MS = 30 * 60 * 1000;

export interface Visit {
  // The last moment the page was open or put away.
  seen: number;
  // The start of "new": when the visitor was last here before this visit; null on the first visit.
  since: number | null;
}

export function loadVisit(storage: StorageLike | null): Visit | null {
  try {
    const raw = storage?.getItem(VISIT_KEY);
    const v = (raw ? JSON.parse(raw) : null) as Partial<Visit> | null;
    if (v && typeof v.seen === 'number' && (v.since === null || typeof v.since === 'number')) return { seen: v.seen, since: v.since };
  } catch {
    // Ignore: it counts as a first visit.
  }
  return null;
}

export function saveVisit(storage: StorageLike | null, visit: Visit): void {
  try {
    storage?.setItem(VISIT_KEY, JSON.stringify(visit));
  } catch {
    // Storage blocked: "New" starts from this page load.
  }
}

// The visit as it stands when the page opens at `now`: after a long enough gap, the time the visitor was last seen becomes
// the start of "new"; otherwise this is still the same visit and nothing moves.
export function nextVisit(stored: Visit | null, now: number): Visit {
  if (!stored) return { seen: now, since: null };
  if (now - stored.seen >= AWAY_MS) return { seen: now, since: stored.seen };
  return { seen: now, since: stored.since };
}

export const isNewSince = (since: number | null, date: string): boolean => since !== null && (Date.parse(date) || 0) > since;
