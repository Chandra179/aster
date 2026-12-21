import { clearConfirmedMutes, type MutePendingMap } from './muted.ts';
import { clearConfirmed, clearConfirmedSaves, type PendingMap, type ReadMap, type SavedMap, type SavePendingMap } from './read-state.ts';

interface ServerState {
  read: ReadMap;
  saved: SavedMap;
  // Names of the blogs the visitor muted.
  muted: string[];
}

export interface Me {
  authEnabled: boolean;
  user: { id: string; name: string | null; picture: string | null } | null;
  // The signed-in visitor's read and saved posts, sent along so the page needs no second request for them.
  state?: ServerState;
}

type Fetcher = typeof fetch;
const BATCH = 500;

// Never throws: if the endpoint is missing or down the visitor is simply treated as signed out.
export async function fetchMe(fetcher: Fetcher = fetch): Promise<Me> {
  try {
    const res = await fetcher('/api/me', { credentials: 'same-origin' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const me = (await res.json()) as Me;
    const out: Me = { authEnabled: Boolean(me.authEnabled), user: me.user ?? null };
    if (me.user && me.state) out.state = { read: me.state.read ?? {}, saved: me.state.saved ?? {}, muted: me.state.muted ?? [] };
    return out;
  } catch {
    return { authEnabled: false, user: null };
  }
}

// One /api/me request per page, shared by the header and the page script.
let me: Promise<Me> | undefined;
export const getMe = (): Promise<Me> => (me ??= fetchMe());

// A different tab can replace the shared session cookie between loading /api/me
// and sending any later batch. Let the Worker check the expected owner atomically.
export function forAccount(id: string, changed: () => void, request: typeof fetch = fetch): typeof fetch {
  return async (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set('x-aster-account', encodeURIComponent(id));
    const res = await request(input, { ...init, headers });
    if (res.status === 401) changed();
    return res;
  };
}

export async function fetchServerState(fetcher: Fetcher = fetch): Promise<ServerState | null> {
  try {
    const res = await fetcher('/api/state', { credentials: 'same-origin' });
    if (!res.ok) return null;
    const body = (await res.json()) as { read?: ReadMap; saved?: SavedMap; muted?: string[] };
    return { read: body.read ?? {}, saved: body.saved ?? {}, muted: body.muted ?? [] };
  } catch {
    return null;
  }
}

async function send(body: string, fetcher: Fetcher): Promise<boolean> {
  try {
    const res = await fetcher('/api/state', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body,
      // Lets the request finish if the page is closing; browsers cap such bodies at 64 KB.
      keepalive: body.length < 60_000,
    });
    return res.ok;
  } catch {
    return false;
  }
}

// Sends pending changes in batches and removes the confirmed ones from `pending` / `saves` / `mutes`.
// Returns false if a request failed (the rest stay pending for the next try).
export async function pushPending(pending: PendingMap, fetcher: Fetcher = fetch, saves: SavePendingMap = {}, mutes: MutePendingMap = {}): Promise<boolean> {
  const entries = Object.entries(pending);
  for (let i = 0; i < entries.length; i += BATCH) {
    const slice = entries.slice(i, i + BATCH);
    const body = JSON.stringify({ changes: slice.map(([link, c]) => ({ link, read: c.read, at: c.at })) });
    if (!(await send(body, fetcher))) return false;
    clearConfirmed(pending, slice.map(([link, c]) => [link, c.at]));
  }
  const saveEntries = Object.entries(saves);
  for (let i = 0; i < saveEntries.length; i += BATCH) {
    const slice = saveEntries.slice(i, i + BATCH);
    const body = JSON.stringify({ changes: [], saves: slice.map(([link, c]) => ({ link, saved: c.saved, at: c.at, item: c.item })) });
    if (!(await send(body, fetcher))) return false;
    clearConfirmedSaves(saves, slice.map(([link, c]) => [link, c.at]));
  }
  const muteEntries = Object.entries(mutes);
  for (let i = 0; i < muteEntries.length; i += BATCH) {
    const slice = muteEntries.slice(i, i + BATCH);
    const body = JSON.stringify({ changes: [], mutes: slice.map(([source, c]) => ({ source, muted: c.muted, at: c.at })) });
    if (!(await send(body, fetcher))) return false;
    clearConfirmedMutes(mutes, slice.map(([source, c]) => [source, c.at]));
  }
  return true;
}
