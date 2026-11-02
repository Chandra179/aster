import type { StorageLike } from './read-state.ts';

// Blogs the visitor has muted, kept in localStorage as a list of source names. A muted blog's posts are left out of the
// Tech view (topic counts, the source row and search too); News, Environment and Invention are not affected.
export const MUTED_KEY = 'reads:muted:v1';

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
