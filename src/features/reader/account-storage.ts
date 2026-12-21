import {
  STORAGE_KEY, SAVED_KEY, PENDING_KEY, SAVED_PENDING_KEY, type StorageLike,
  getSyncedUser, loadRead, loadSaved, recordChange, recordSave, type PendingMap, type SavePendingMap,
} from './read-state.ts';
import { MUTED_KEY, MUTE_PENDING_KEY, loadMuted, recordMute, type MutePendingMap } from './muted.ts';

export const ACTIVE_ACCOUNT = 'reads:active-account';
const snapshots = [STORAGE_KEY, SAVED_KEY, MUTED_KEY];
const queues = [PENDING_KEY, SAVED_PENDING_KEY, MUTE_PENDING_KEY];

// Guest snapshots can be imported once. Queues always belong to the account that created them.
export function accountStorage(raw: StorageLike | null, id: string | null) {
  const prefix = id ? `reads:user:${encodeURIComponent(id)}:` : 'reads:guest:';
  const key = (name: string) => prefix + name;
  const storage: StorageLike | null = raw && {
    getItem: name => raw.getItem(key(name)),
    setItem: (name, value) => raw.setItem(key(name), value),
  };
  // Pre-isolation installations used a single set of keys. Never expose another user's data,
  // even on the first paint while the session is unknown. Unowned queues cannot be trusted.
  if (raw && storage && getSyncedUser(raw) === id) {
    for (const name of id ? [...snapshots, ...queues] : snapshots) {
      try {
        const previous = raw.getItem(name);
        if (!previous) continue;
        if (storage.getItem(name) === null) storage.setItem(name, previous);
        raw.setItem(name, '');
      } catch { /* A full or blocked store must not fall back to another scope. */ }
    }
  }
  return { storage, key };
}

// Claim snapshots from the current guest scope. Persist the destination queue before
// clearing each snapshot so a failed request can be retried by this account alone.
export function importGuest(raw: StorageLike | null, id: string, pending: PendingMap, saves: SavePendingMap, mutes: MutePendingMap) {
  const guest = accountStorage(raw, null).storage;
  const owner = accountStorage(raw, id).storage;
  if (!guest || !owner) return;
  const now = Date.now();
  for (const [link, at] of Object.entries(loadRead(guest))) {
    if (!pending[link] || pending[link].at < at) recordChange(pending, link, true, at);
  }
  for (const [link, { item, at }] of Object.entries(loadSaved(guest))) {
    if (!saves[link] || saves[link].at < at) recordSave(saves, link, true, item, at);
  }
  for (const name of loadMuted(guest)) {
    // Guest snapshots have no timestamp. Keep any change already queued for this account.
    if (!Object.hasOwn(mutes, name)) recordMute(mutes, name, true, now);
  }
  for (const [snapshot, queue, data] of [
    [STORAGE_KEY, PENDING_KEY, pending], [SAVED_KEY, SAVED_PENDING_KEY, saves], [MUTED_KEY, MUTE_PENDING_KEY, mutes],
  ] as const) {
    try {
      if (!guest.getItem(snapshot)) continue;
      owner.setItem(queue, JSON.stringify(data));
      guest.setItem(snapshot, '');
    } catch { /* sync can still proceed in memory */ }
  }
}
