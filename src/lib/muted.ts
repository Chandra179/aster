import type { StorageLike } from './read-state.ts';

// Blogs the visitor has muted, kept in localStorage as a list of source names. A muted blog's posts are left out of the
// Tech view (topic counts, the source row and search too); News, Environment and Invention are not affected.
export const MUTED_KEY = 'reads:muted:v1';
// Mute changes made while signed in that the server has not confirmed yet: { [source]: { muted, at } }.
export const MUTE_PENDING_KEY = 'reads:muted-pending:v1';

export interface MutePending {
  muted: boolean;
  at: number;
}
export type MutePendingMap = Record<string, MutePending>;

// Missing, blocked or corrupt storage gives an empty set.
export function loadMuted(storage: StorageLike | null): Set<string> {
  try {
    const raw = storage?.getItem(MUTED_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (Array.isArray(parsed)) return new Set(parsed.filter((n): n is string => typeof n === 'string'));
  } catch {
    // Ignore: the page works without memory.
  }
  return new Set();
}

export function saveMuted(storage: StorageLike | null, muted: ReadonlySet<string>): void {
  try {
    storage?.setItem(MUTED_KEY, JSON.stringify([...muted]));
  } catch {
    // Quota exceeded or storage blocked: the choice lasts until the page closes.
  }
}

// The set after muting the source, or unmuting it when it is muted already. The input is left alone.
export function toggleMuted(muted: ReadonlySet<string>, name: string): Set<string> {
  const next = new Set(muted);
  if (!next.delete(name)) next.add(name);
  return next;
}

export function loadMutePending(storage: StorageLike | null): MutePendingMap {
  const map: MutePendingMap = {};
  try {
    const raw = storage?.getItem(MUTE_PENDING_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === 'object') {
      for (const [source, c] of Object.entries(parsed)) {
        const { muted, at } = (c ?? {}) as Partial<MutePending>;
        if (typeof muted === 'boolean' && typeof at === 'number') map[source] = { muted, at };
      }
    }
  } catch {
    // Ignore: nothing is pending.
  }
  return map;
}

export function saveMutePending(storage: StorageLike | null, map: MutePendingMap): void {
  try {
    storage?.setItem(MUTE_PENDING_KEY, JSON.stringify(map));
  } catch {
    // Storage blocked: the change is still sent while the page stays open.
  }
}

// A later change to the same source replaces the earlier one.
export function recordMute(pending: MutePendingMap, source: string, muted: boolean, at: number = Date.now()): void {
  pending[source] = { muted, at };
}

// Puts unconfirmed changes on top of a muted set, e.g. the one just fetched from the server.
export function applyMutePending(muted: Set<string>, pending: MutePendingMap): void {
  for (const [source, c] of Object.entries(pending)) {
    if (c.muted) muted.add(source);
    else muted.delete(source);
  }
}

// Drops the changes the server confirmed, but keeps one that was changed again while it was in flight.
export function clearConfirmedMutes(pending: MutePendingMap, confirmed: [string, number][]): void {
  for (const [source, at] of confirmed) if (pending[source]?.at === at) delete pending[source];
}

// On sign-out: forget this account's muted sources so the next person on this browser starts clean.
export function clearMuted(storage: StorageLike | null): void {
  for (const key of [MUTED_KEY, MUTE_PENDING_KEY]) {
    try {
      storage?.setItem(key, key === MUTED_KEY ? '[]' : '{}');
    } catch {
      // Ignore.
    }
  }
}
