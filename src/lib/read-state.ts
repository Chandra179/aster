// Which posts a visitor has opened, kept in localStorage as { [post link]: time marked read }.
export const STORAGE_KEY = 'reads:read:v1';
const MAX_AGE_MS = 365 * 24 * 60 * 60 * 1000;

export type ReadMap = Record<string, number>;
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

// Missing, blocked or corrupt storage gives an empty map; entries older than a year are dropped.
export function loadRead(storage: StorageLike | null, now: number = Date.now()): ReadMap {
  const map: ReadMap = {};
  try {
    const raw = storage?.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === 'object') {
      for (const [link, at] of Object.entries(parsed)) {
        if (typeof at === 'number' && now - at < MAX_AGE_MS) map[link] = at;
      }
    }
  } catch {
    // Ignore: the page works without memory.
  }
  return map;
}

export function saveRead(storage: StorageLike | null, map: ReadMap): void {
  try {
    storage?.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Quota exceeded or storage blocked: keep going, the state lasts until the page closes.
  }
}

export const isRead = (map: ReadMap, link: string) => link in map;

export function markRead(map: ReadMap, link: string, now: number = Date.now()): void {
  if (!(link in map)) map[link] = now;
}

export function markUnread(map: ReadMap, link: string): void {
  delete map[link];
}

export function markAllRead(map: ReadMap, links: string[], now: number = Date.now()): void {
  for (const link of links) markRead(map, link, now);
}

export function markAllUnread(map: ReadMap, links: string[]): void {
  for (const link of links) markUnread(map, link);
}
