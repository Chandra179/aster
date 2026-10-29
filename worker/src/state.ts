import { getSessionUser, type AuthEnv } from './auth.ts';
import { json, sameOrigin } from './http.ts';

export const MAX_CHANGES = 500;
const MAX_LINK_LENGTH = 2048;
const MAX_BODY_BYTES = 256 * 1024;
const KEEP_MS = 365 * 24 * 60 * 60 * 1000;

export interface Change {
  link: string;
  read: boolean;
  at: number;
}

export class BadRequest extends Error {}

// Validates a POST body: { changes: [{ link, read, at }] }. `at` is clamped to now so a wrong
// device clock cannot win every later conflict.
export function parseChanges(body: unknown, now: number): Change[] {
  const list = (body as { changes?: unknown } | null)?.changes;
  if (!Array.isArray(list)) throw new BadRequest('changes must be a list');
  if (list.length > MAX_CHANGES) throw new BadRequest(`at most ${MAX_CHANGES} changes per request`);
  return list.map((c) => {
    const { link, read, at } = (c ?? {}) as Partial<Change>;
    if (typeof link !== 'string' || !link || link.length > MAX_LINK_LENGTH) throw new BadRequest('bad link');
    if (typeof read !== 'boolean') throw new BadRequest('read must be true or false');
    if (typeof at !== 'number' || !Number.isFinite(at) || at <= 0) throw new BadRequest('bad time');
    return { link, read, at: Math.min(Math.floor(at), now) };
  });
}

export async function handleGetState(request: Request, env: AuthEnv, now: number = Date.now()): Promise<Response> {
  const user = await getSessionUser(request, env, now);
  if (!user) return json({ error: 'Sign in first' }, 401);
  const { results } = await env
    .DB!.prepare('SELECT article_link, read_at FROM article_state WHERE user_id = ? AND read_at IS NOT NULL AND updated_at > ?')
    .bind(user.id, now - KEEP_MS)
    .all<{ article_link: string; read_at: number }>();
  return json({ read: Object.fromEntries(results.map((r) => [r.article_link, r.read_at])) });
}

export async function handlePostState(request: Request, env: AuthEnv, now: number = Date.now()): Promise<Response> {
  if (!sameOrigin(request) || !(request.headers.get('content-type') ?? '').startsWith('application/json')) {
    return json({ error: 'Not allowed' }, 403);
  }
  const user = await getSessionUser(request, env, now);
  if (!user) return json({ error: 'Sign in first' }, 401);
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) throw new BadRequest('body too large');
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new BadRequest('body must be JSON');
    }
    const changes = parseChanges(body, now);
    const db = env.DB!;
    // The newest write per post wins, whichever device sent it.
    const upsert = db.prepare(
      `INSERT INTO article_state (user_id, article_link, read_at, archived_at, updated_at) VALUES (?, ?, ?, NULL, ?)
       ON CONFLICT (user_id, article_link) DO UPDATE SET read_at = excluded.read_at, updated_at = excluded.updated_at
       WHERE excluded.updated_at > article_state.updated_at`,
    );
    await db.batch([
      db.prepare('DELETE FROM article_state WHERE user_id = ? AND updated_at < ?').bind(user.id, now - KEEP_MS),
      ...changes.map((c) => upsert.bind(user.id, c.link, c.read ? c.at : null, c.at)),
    ]);
    return json({ ok: true, saved: changes.length });
  } catch (err) {
    if (err instanceof BadRequest) return json({ error: err.message }, 400);
    throw err;
  }
}
