import { authEnabled, getSessionUser, type AuthEnv } from './auth.ts';
import { isHttpUrl } from '../../src/lib/url.ts';
import { json, readTextUpTo, sameOrigin } from './http.ts';

export const MAX_CHANGES = 500;
const MAX_LINK_LENGTH = 2048;
// 256K characters, which is what the check used to count, at up to 3 bytes each: a full batch of 500 saves is about 100 KB with
// English titles and more with titles in other scripts, and a batch the page cannot get through would never sync.
const MAX_BODY_BYTES = 3 * 256 * 1024;
export const MAX_SAVED = 1000;
export const MAX_MUTED = 200;
const MAX_SOURCE_LENGTH = 100;
const KEEP_MS = 365 * 24 * 60 * 60 * 1000;

export interface Change {
  link: string;
  read: boolean;
  at: number;
}

export interface SavedItem {
  source: string;
  title: string;
  date: string;
}

export interface SaveChange {
  link: string;
  saved: boolean;
  at: number;
  item?: SavedItem;
}

export interface MuteChange {
  source: string;
  muted: boolean;
  at: number;
}

export class BadRequest extends Error {}

// Validates the optional `mutes` list: [{ source, muted, at }]. A `source` is a blog's name, or `word:<text>` / `follow:<text>` for a muted or followed word. `at` is clamped to now, as for reads.
export function parseMutes(body: unknown, now: number): MuteChange[] {
  const list = (body as { mutes?: unknown } | null)?.mutes;
  if (list === undefined) return [];
  if (!Array.isArray(list)) throw new BadRequest('mutes must be a list');
  if (list.length > MAX_CHANGES) throw new BadRequest(`at most ${MAX_CHANGES} mutes per request`);
  return list.map((c) => {
    const { source, muted, at } = (c ?? {}) as Partial<MuteChange>;
    if (typeof source !== 'string' || !source.trim() || source.length > MAX_SOURCE_LENGTH) throw new BadRequest('bad source');
    if (typeof muted !== 'boolean') throw new BadRequest('muted must be true or false');
    if (typeof at !== 'number' || !Number.isFinite(at) || at <= 0) throw new BadRequest('bad time');
    return { source, muted, at: Math.min(Math.floor(at), now) };
  });
}

// Validates a POST body: { changes: [{ link, read, at }] }. `at` is clamped to now so a wrong
// device clock cannot win every later conflict.
export function parseChanges(body: unknown, now: number): Change[] {
  const list = (body as { changes?: unknown } | null)?.changes;
  if (!Array.isArray(list)) throw new BadRequest('changes must be a list');
  if (list.length > MAX_CHANGES) throw new BadRequest(`at most ${MAX_CHANGES} changes per request`);
  return list.map((c) => {
    const { link, read, at } = (c ?? {}) as Partial<Change>;
    if (typeof link !== 'string' || link.length > MAX_LINK_LENGTH || !isHttpUrl(link)) throw new BadRequest('bad link');
    if (typeof read !== 'boolean') throw new BadRequest('read must be true or false');
    if (typeof at !== 'number' || !Number.isFinite(at) || at <= 0) throw new BadRequest('bad time');
    return { link, read, at: Math.min(Math.floor(at), now) };
  });
}

// Validates the optional `saves` list: [{ link, saved, at, item }]. A save needs the item snapshot.
export function parseSaves(body: unknown, now: number): SaveChange[] {
  const list = (body as { saves?: unknown } | null)?.saves;
  if (list === undefined) return [];
  if (!Array.isArray(list)) throw new BadRequest('saves must be a list');
  if (list.length > MAX_CHANGES) throw new BadRequest(`at most ${MAX_CHANGES} saves per request`);
  return list.map((c) => {
    const { link, saved, at, item } = (c ?? {}) as Partial<SaveChange>;
    if (typeof link !== 'string' || link.length > MAX_LINK_LENGTH || !isHttpUrl(link)) throw new BadRequest('bad link');
    if (typeof saved !== 'boolean') throw new BadRequest('saved must be true or false');
    if (typeof at !== 'number' || !Number.isFinite(at) || at <= 0) throw new BadRequest('bad time');
    const change: SaveChange = { link, saved, at: Math.min(Math.floor(at), now) };
    if (saved) {
      const { source, title, date } = (item ?? {}) as Partial<SavedItem>;
      if (typeof source !== 'string' || typeof title !== 'string' || typeof date !== 'string') throw new BadRequest('bad item');
      change.item = { source: source.slice(0, 100), title: title.slice(0, 500), date: date.slice(0, 40) };
    }
    return change;
  });
}

function parseItem(raw: string | null): SavedItem | null {
  try {
    const v = raw ? (JSON.parse(raw) as Partial<SavedItem>) : null;
    return v && typeof v.source === 'string' && typeof v.title === 'string' && typeof v.date === 'string'
      ? { source: v.source, title: v.title, date: v.date }
      : null;
  } catch {
    return null;
  }
}

async function loadState(env: AuthEnv, userId: string, now: number) {
  const db = env.DB!;
  const [reads, saves, mutes] = await Promise.all([
    db
      .prepare('SELECT article_link, read_at FROM article_state WHERE user_id = ? AND read_at IS NOT NULL AND updated_at > ?')
      .bind(userId, now - KEEP_MS)
      .all<{ article_link: string; read_at: number }>(),
    db
      .prepare('SELECT article_link, archived_at, archived_item FROM article_state WHERE user_id = ? AND archived_at IS NOT NULL')
      .bind(userId)
      .all<{ article_link: string; archived_at: number; archived_item: string | null }>(),
    db.prepare('SELECT source FROM muted_sources WHERE user_id = ? AND muted = 1 ORDER BY source').bind(userId).all<{ source: string }>(),
  ]);
  const saved: Record<string, { at: number; item: SavedItem }> = {};
  for (const r of saves.results) {
    const item = parseItem(r.archived_item);
    if (item) saved[r.article_link] = { at: r.archived_at, item };
  }
  return { read: Object.fromEntries(reads.results.map((r) => [r.article_link, r.read_at])), saved, muted: mutes.results.map((r) => r.source) };
}

export async function handleGetState(request: Request, env: AuthEnv, now: number = Date.now()): Promise<Response> {
  const user = await getSessionUser(request, env, now);
  if (!user) return json({ error: 'Sign in first' }, 401);
  return json(await loadState(env, user.id, now));
}

// /api/me plus the visitor's read and saved posts, from one session lookup, so the page needs one round trip
// to the database after sign-in instead of two in a row. Signed out, it answers like /api/me.
export async function handleMeWithState(request: Request, env: AuthEnv, now: number = Date.now()): Promise<Response> {
  if (!authEnabled(env)) return json({ authEnabled: false, user: null });
  const user = await getSessionUser(request, env, now);
  if (!user) return json({ authEnabled: true, user: null });
  return json({
    authEnabled: true,
    user: { name: user.name, picture: user.picture, id: user.id },
    state: await loadState(env, user.id, now),
  });
}

export async function handlePostState(request: Request, env: AuthEnv, now: number = Date.now()): Promise<Response> {
  if (!sameOrigin(request) || !(request.headers.get('content-type') ?? '').startsWith('application/json')) {
    return json({ error: 'Not allowed' }, 403);
  }
  const user = await getSessionUser(request, env, now);
  if (!user) return json({ error: 'Sign in first' }, 401);
  try {
    const text = await readTextUpTo(request, MAX_BODY_BYTES);
    if (text === null) throw new BadRequest('body too large');
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new BadRequest('body must be JSON');
    }
    const changes = parseChanges(body, now);
    const saves = parseSaves(body, now);
    const mutes = parseMutes(body, now);
    const db = env.DB!;
    const adds = saves.filter((c) => c.saved).length;
    if (adds) {
      const row = await db
        .prepare('SELECT COUNT(*) AS n FROM article_state WHERE user_id = ? AND archived_at IS NOT NULL')
        .bind(user.id)
        .first<{ n: number }>();
      if ((row?.n ?? 0) + adds > MAX_SAVED) throw new BadRequest(`at most ${MAX_SAVED} saved posts`);
    }
    const muteAdds = mutes.filter((c) => c.muted).length;
    if (muteAdds) {
      const row = await db.prepare('SELECT COUNT(*) AS n FROM muted_sources WHERE user_id = ? AND muted = 1').bind(user.id).first<{ n: number }>();
      if ((row?.n ?? 0) + muteAdds > MAX_MUTED) throw new BadRequest(`at most ${MAX_MUTED} muted sources`);
    }
    // The newest write per post wins, whichever device sent it.
    const upsert = db.prepare(
      `INSERT INTO article_state (user_id, article_link, read_at, archived_at, updated_at) VALUES (?, ?, ?, NULL, ?)
       ON CONFLICT (user_id, article_link) DO UPDATE SET read_at = excluded.read_at, updated_at = excluded.updated_at
       WHERE excluded.updated_at > article_state.updated_at`,
    );
    // Saves are timestamped separately (archived_updated_at), so a save never blocks or loses to a read
    // change on the same post. A fresh save-only row starts with updated_at 0 so any read write wins there.
    const upsertSave = db.prepare(
      `INSERT INTO article_state (user_id, article_link, read_at, archived_at, updated_at, archived_updated_at, archived_item)
       VALUES (?, ?, NULL, ?, 0, ?, ?)
       ON CONFLICT (user_id, article_link) DO UPDATE SET archived_at = excluded.archived_at,
         archived_item = excluded.archived_item, archived_updated_at = excluded.archived_updated_at
       WHERE excluded.archived_updated_at > article_state.archived_updated_at`,
    );
    const upsertMute = db.prepare(
      `INSERT INTO muted_sources (user_id, source, muted, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (user_id, source) DO UPDATE SET muted = excluded.muted, updated_at = excluded.updated_at
       WHERE excluded.updated_at > muted_sources.updated_at`,
    );
    await db.batch([
      // An unmute is only kept as long as an older mute from another device could still arrive.
      db.prepare('DELETE FROM muted_sources WHERE user_id = ? AND muted = 0 AND updated_at < ?').bind(user.id, now - KEEP_MS),
      // Saved posts are kept; only old read state (and rows left empty by an unsave) is pruned.
      db.prepare('DELETE FROM article_state WHERE user_id = ? AND archived_at IS NULL AND updated_at < ?').bind(user.id, now - KEEP_MS),
      ...changes.map((c) => upsert.bind(user.id, c.link, c.read ? c.at : null, c.at)),
      ...saves.map((c) =>
        upsertSave.bind(user.id, c.link, c.saved ? c.at : null, c.at, c.saved ? JSON.stringify(c.item) : null),
      ),
      ...mutes.map((c) => upsertMute.bind(user.id, c.source, c.muted ? 1 : 0, c.at)),
    ]);
    return json({ ok: true, saved: changes.length + saves.length + mutes.length });
  } catch (err) {
    if (err instanceof BadRequest) return json({ error: err.message }, 400);
    throw err;
  }
}
