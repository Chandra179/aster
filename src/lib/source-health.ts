// What the Source health page says about each source. Pure: the page feeds it what /reads.json and /api/news already return.

export type HealthStatus = 'failing' | 'waiting' | 'quiet' | 'reading';

// A source that reads fine but has posted nothing for this long is called quiet.
export const QUIET_DAYS = 14;
const DAY = 86_400_000;

// Areas whose feed addresses were written from memory and not yet seen reading (CLAUDE.md). A failure there is likely a wrong address.
export const UNCONFIRMED_AREAS: readonly string[] = ['Invention'];

export interface FeedRow {
  ok: number | boolean | null;
  error?: string | null;
  checked_at?: string | null;
}

export interface Health {
  // null: never read yet.
  ok: boolean | null;
  error?: string;
  checkedAt: string | null;
}

// One outlet can have several feeds. It is failing only when every feed it has failed, as on the Sources list, and its
// last read is the latest of them. A feed with no row yet counts as unread.
export function rollUp(feedCount: number, rows: readonly FeedRow[]): Health {
  const read = rows.filter((r) => r.checked_at);
  if (!read.length) return { ok: null, checkedAt: null };
  const checkedAt = read.map((r) => r.checked_at as string).sort().at(-1)!;
  const failing = read.filter((r) => !r.ok);
  if (failing.length === feedCount) return { ok: false, error: failing[0]!.error ?? 'Unknown error', checkedAt };
  return { ok: true, checkedAt };
}

export interface HealthRow {
  name: string;
  area: string;
  status: HealthStatus;
  error?: string;
  checkedAt: string | null;
  // Milliseconds since epoch, or null when no post is known.
  lastPost: number | null;
  // Posts dated in the 7 days to `now`.
  posts7: number;
  unconfirmed: boolean;
}

export function healthRow(name: string, area: string, health: Health, postDates: readonly number[], now: number): HealthRow {
  const dates = postDates.filter((d) => Number.isFinite(d) && d <= now + DAY);
  const lastPost = dates.length ? Math.max(...dates) : null;
  const posts7 = dates.filter((d) => now - d <= 7 * DAY).length;
  let status: HealthStatus;
  if (health.ok === null) status = 'waiting';
  else if (!health.ok) status = 'failing';
  else if (lastPost === null || now - lastPost > QUIET_DAYS * DAY) status = 'quiet';
  else status = 'reading';
  return { name, area, status, error: health.ok === false ? health.error : undefined, checkedAt: health.checkedAt, lastPost, posts7, unconfirmed: UNCONFIRMED_AREAS.includes(area) };
}

const ORDER: Record<HealthStatus, number> = { failing: 0, quiet: 1, waiting: 2, reading: 3 };

// Failing first, then quiet, then not yet read, then fine; by name within each.
export function sortRows(rows: readonly HealthRow[]): HealthRow[] {
  return [...rows].sort((a, b) => ORDER[a.status] - ORDER[b.status] || a.name.localeCompare(b.name));
}

export function counts(rows: readonly HealthRow[]): Record<HealthStatus, number> & { total: number; unconfirmed: number } {
  const c = { failing: 0, waiting: 0, quiet: 0, reading: 0, total: rows.length, unconfirmed: 0 };
  for (const r of rows) {
    c[r.status]++;
    if (r.unconfirmed) c.unconfirmed++;
  }
  return c;
}

// "3 min ago", "5 h ago", "2 days ago"; "Never" for no time.
export function ago(ms: number | null, now: number): string {
  if (ms === null || !Number.isFinite(ms)) return 'Never';
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return 'Just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  const d = Math.floor(s / 86400);
  return `${d} day${d === 1 ? '' : 's'} ago`;
}
