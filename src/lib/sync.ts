import { clearConfirmed, type PendingMap, type ReadMap } from './read-state.ts';

export interface Me {
  authEnabled: boolean;
  user: { id: string; name: string | null; picture: string | null } | null;
}

type Fetcher = typeof fetch;
const BATCH = 500;

// Never throws: if the endpoint is missing or down the visitor is simply treated as signed out.
export async function fetchMe(fetcher: Fetcher = fetch): Promise<Me> {
  try {
    const res = await fetcher('/api/me', { credentials: 'same-origin' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const me = (await res.json()) as Me;
    return { authEnabled: Boolean(me.authEnabled), user: me.user ?? null };
  } catch {
    return { authEnabled: false, user: null };
  }
}

export async function fetchServerRead(fetcher: Fetcher = fetch): Promise<ReadMap | null> {
  try {
    const res = await fetcher('/api/state', { credentials: 'same-origin' });
    if (!res.ok) return null;
    const body = (await res.json()) as { read?: ReadMap };
    return body.read ?? {};
  } catch {
    return null;
  }
}

// Sends pending changes in batches and removes the confirmed ones from `pending`.
// Returns false if a request failed (the rest stay pending for the next try).
export async function pushPending(pending: PendingMap, fetcher: Fetcher = fetch): Promise<boolean> {
  const entries = Object.entries(pending);
  for (let i = 0; i < entries.length; i += BATCH) {
    const slice = entries.slice(i, i + BATCH);
    const body = JSON.stringify({ changes: slice.map(([link, c]) => ({ link, read: c.read, at: c.at })) });
    try {
      const res = await fetcher('/api/state', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body,
        // Lets the request finish if the page is closing; browsers cap such bodies at 64 KB.
        keepalive: body.length < 60_000,
      });
      if (!res.ok) return false;
    } catch {
      return false;
    }
    clearConfirmed(pending, slice.map(([link, c]) => [link, c.at]));
  }
  return true;
}
