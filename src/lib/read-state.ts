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

// Changes made while signed in that the server has not confirmed yet: { [link]: { read, at } }.
// They survive a closed tab or a failed request in localStorage and are sent again later.
export const PENDING_KEY = 'reads:pending:v1';
// The account this browser's read state was last synced with.
export const SYNCED_KEY = 'reads:synced-user:v1';

export interface PendingChange {
  read: boolean;
  at: number;
}
export type PendingMap = Record<string, PendingChange>;

export function loadPending(storage: StorageLike | null): PendingMap {
  const map: PendingMap = {};
  try {
    const raw = storage?.getItem(PENDING_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === 'object') {
      for (const [link, c] of Object.entries(parsed)) {
        const { read, at } = (c ?? {}) as Partial<PendingChange>;
        if (typeof read === 'boolean' && typeof at === 'number') map[link] = { read, at };
      }
    }
  } catch {
    // Ignore: nothing is pending.
  }
  return map;
}

export function savePending(storage: StorageLike | null, map: PendingMap): void {
  try {
    storage?.setItem(PENDING_KEY, JSON.stringify(map));
  } catch {
    // Storage blocked: the change is still sent while the page stays open.
  }
}

// A later change to the same post replaces the earlier one.
export function recordChange(pending: PendingMap, link: string, read: boolean, at: number = Date.now()): void {
  pending[link] = { read, at };
}

// Puts unconfirmed changes on top of a read map, e.g. the one just fetched from the server.
export function applyPending(map: ReadMap, pending: PendingMap): void {
  for (const [link, { read, at }] of Object.entries(pending)) {
    if (read) map[link] = at;
    else delete map[link];
  }
}

// Drops the changes the server confirmed, but keeps one that was changed again while it was in flight.
export function clearConfirmed(pending: PendingMap, confirmed: [string, number][]): void {
  for (const [link, at] of confirmed) if (pending[link]?.at === at) delete pending[link];
}

export const getSyncedUser = (storage: StorageLike | null): string | null => {
  try {
    return storage?.getItem(SYNCED_KEY) || null;
  } catch {
    return null;
  }
};

export function setSyncedUser(storage: StorageLike | null, userId: string): void {
  try {
    storage?.setItem(SYNCED_KEY, userId);
  } catch {
    // Ignore.
  }
}

// On sign-out: forget this account's read posts so the next person on this browser starts clean.
export function clearLocalState(storage: StorageLike | null): void {
  for (const key of [STORAGE_KEY, PENDING_KEY]) {
    try {
      storage?.setItem(key, '{}');
    } catch {
      // Ignore.
    }
  }
  try {
    storage?.setItem(SYNCED_KEY, '');
  } catch {
    // Ignore.
  }
}
