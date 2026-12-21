import { base64url, json, parseCookies, randomToken, serializeCookie, sameOrigin, sha256, sha256Hex } from '../platform/http.ts';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];
const OAUTH_COOKIE = 'oauth';
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;

export interface AuthEnv {
  DB?: D1Database;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  // Public origin of the site, e.g. https://aster.chan179.com. Pins the OAuth redirect URI; falls back to the request's origin.
  SITE_ORIGIN?: string;
}

interface SessionUser {
  id: string;
  name: string | null;
  picture: string | null;
}

class AuthError extends Error {}

// Sign-in is off until the database, client id and client secret are all configured.
export const authEnabled = (env: AuthEnv) => Boolean(env.DB && env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);

export async function pkceChallenge(verifier: string): Promise<string> {
  return base64url(await sha256(verifier));
}

function decodeJwtPayload(jwt: string): Record<string, unknown> {
  const part = jwt.split('.')[1];
  if (!part) throw new AuthError('Malformed id_token');
  try {
    const bytes = Uint8Array.from(atob(part.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new AuthError('Malformed id_token');
  }
}

// The id_token comes straight from Google's token endpoint over TLS, so its signature does not need
// checking (OpenID Connect Core 3.1.3.7); the claims still do.
export function verifyIdTokenClaims(
  claims: Record<string, unknown>,
  { clientId, nonce, now }: { clientId: string; nonce: string; now: number },
): { sub: string; name: string | null; picture: string | null } {
  if (typeof claims.iss !== 'string' || !ISSUERS.includes(claims.iss)) throw new AuthError('Wrong issuer');
  const aud = claims.aud;
  if (aud !== clientId && !(Array.isArray(aud) && aud.includes(clientId))) throw new AuthError('Wrong audience');
  if (typeof claims.exp !== 'number' || claims.exp * 1000 <= now) throw new AuthError('Token expired');
  if (claims.nonce !== nonce) throw new AuthError('Wrong nonce');
  if (typeof claims.sub !== 'string' || !claims.sub) throw new AuthError('Missing subject');
  return {
    sub: claims.sub,
    name: typeof claims.name === 'string' ? claims.name : null,
    picture: typeof claims.picture === 'string' && isHttpsUrl(claims.picture) ? claims.picture : null,
  };
}

const isHttpsUrl = (value: string) => {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
};
const isSecure = (request: Request) => new URL(request.url).protocol === 'https:';
const redirectUri = (request: Request, env: AuthEnv) => `${env.SITE_ORIGIN?.replace(/\/+$/, '') || new URL(request.url).origin}/auth/callback`;
// The __Host- prefix makes browsers insist on Secure, Path=/ and no Domain; plain http (local dev) cannot use it.
export const sessionCookieName = (request: Request) => (isSecure(request) ? '__Host-session' : 'session');
const clearCookie = (name: string, request: Request, path = '/') =>
  serializeCookie(name, '', { path, maxAge: 0, secure: isSecure(request) });

function redirect(location: string, cookies: string[] = []): Response {
  const headers = new Headers({ location, 'cache-control': 'no-store' });
  for (const c of cookies) headers.append('set-cookie', c);
  return new Response(null, { status: 302, headers });
}

// Where to send the reader after signing in: the page they came from (`?next=/?news=1&story=...`). Only the home page with a
// query string is allowed, so the sign-in cannot be used to send someone to another site or to another route of this one.
export function safeNext(raw: string | null | undefined): string {
  if (!raw || raw.length > 1200 || !raw.startsWith('/') || /[\u0000-\u001f\u007f\\]/.test(raw)) return '/';
  try {
    const url = new URL(raw, 'https://site.invalid');
    return url.origin === 'https://site.invalid' && url.pathname === '/' ? `/${url.search}` : '/';
  } catch {
    return '/';
  }
}

export async function handleLogin(request: Request, env: AuthEnv): Promise<Response> {
  if (!authEnabled(env)) return json({ error: 'Sign-in is not configured' }, 503);
  const state = randomToken();
  const verifier = randomToken(48);
  const nonce = randomToken();
  const url = new URL(AUTH_URL);
  url.search = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID!,
    redirect_uri: redirectUri(request, env),
    response_type: 'code',
    scope: 'openid profile',
    state,
    nonce,
    code_challenge: await pkceChallenge(verifier),
    code_challenge_method: 'S256',
    prompt: 'select_account',
  }).toString();
  // The state, verifier and nonce ride in a short-lived cookie that only the callback path receives, and so does the page to
  // return to (base64url, which has no dots, as a fourth part; absent when the reader came from the home page).
  const next = safeNext(new URL(request.url).searchParams.get('next'));
  const back = next === '/' ? '' : `.${base64url(new TextEncoder().encode(next))}`;
  const cookie = serializeCookie(OAUTH_COOKIE, `${state}.${verifier}.${nonce}${back}`, {
    path: '/auth',
    maxAge: 600,
    secure: isSecure(request),
  });
  return redirect(url.toString(), [cookie]);
}

type Fetcher = (input: string, init: RequestInit) => Promise<Response>;

export async function handleCallback(
  request: Request,
  env: AuthEnv,
  fetcher: Fetcher = fetch,
  now: number = Date.now(),
): Promise<Response> {
  if (!authEnabled(env)) return json({ error: 'Sign-in is not configured' }, 503);
  const url = new URL(request.url);
  // Any failure sends the browser back to the site, which shows a "couldn't sign in" banner. The reason is only logged.
  const fail = (reason: string) => {
    console.log(`sign-in failed: ${reason}`);
    return redirect('/?signin=failed', [clearCookie(OAUTH_COOKIE, request, '/auth')]);
  };

  if (url.searchParams.get('error')) return fail('access was denied');
  const [state, verifier, nonce, back] = (parseCookies(request.headers.get('cookie'))[OAUTH_COOKIE] ?? '').split('.');
  const code = url.searchParams.get('code');
  if (!state || !verifier || !nonce || !code || url.searchParams.get('state') !== state) {
    return fail('the sign-in request expired or did not match. Try again.');
  }

  let claims;
  try {
    const res = await fetcher(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: env.GOOGLE_CLIENT_ID!,
        client_secret: env.GOOGLE_CLIENT_SECRET!,
        redirect_uri: redirectUri(request, env),
        grant_type: 'authorization_code',
        code_verifier: verifier,
      }),
    });
    if (!res.ok) throw new AuthError(`Google answered ${res.status}`);
    const body = (await res.json()) as { id_token?: string };
    if (!body.id_token) throw new AuthError('No id_token');
    claims = verifyIdTokenClaims(decodeJwtPayload(body.id_token), { clientId: env.GOOGLE_CLIENT_ID!, nonce, now });
  } catch (err) {
    return fail(err instanceof AuthError ? err.message : 'could not reach Google');
  }

  // A database problem (for example migrations not applied yet) sends the visitor back with the banner, not an error page.
  let session: string;
  try {
    const db = env.DB!;
    const user = await db
      .prepare(
        `INSERT INTO users (id, google_sub, name, picture, created_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (google_sub) DO UPDATE SET name = excluded.name, picture = excluded.picture
         RETURNING id`,
      )
      .bind(crypto.randomUUID(), claims.sub, claims.name, claims.picture, now)
      .first<{ id: string }>();
    if (!user) return fail('could not save the account');

    const token = randomToken();
    await db.batch([
      db.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now),
      db
        .prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
        .bind(await sha256Hex(token), user.id, now, now + SESSION_MS),
    ]);
    session = serializeCookie(sessionCookieName(request), token, {
      maxAge: SESSION_MS / 1000,
      secure: isSecure(request),
    });
  } catch (err) {
    console.error('sign-in database error', err);
    return fail('could not save the account');
  }
  let next = '/';
  try {
    if (back) next = safeNext(new TextDecoder().decode(Uint8Array.from(atob(back.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))));
  } catch {
    // A cookie that does not decode goes to the home page.
  }
  return redirect(next, [session, clearCookie(OAUTH_COOKIE, request, '/auth')]);
}

export async function getSessionUser(request: Request, env: AuthEnv, now: number = Date.now()): Promise<SessionUser | null> {
  if (!authEnabled(env)) return null;
  const token = parseCookies(request.headers.get('cookie'))[sessionCookieName(request)];
  if (!token) return null;
  const user = await env
    .DB!.prepare(
      `SELECT u.id AS id, u.name AS name, u.picture AS picture
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
    )
    .bind(await sha256Hex(token), now)
    .first<SessionUser>();
  // A tab may be syncing an earlier account after another tab replaced the cookie.
  const expected = request.headers.get('x-aster-account');
  return user && expected !== null && expected !== encodeURIComponent(user.id) ? null : user;
}

export async function handleLogout(request: Request, env: AuthEnv): Promise<Response> {
  if (request.method !== 'POST' || !sameOrigin(request)) return json({ error: 'Not allowed' }, 403);
  const token = parseCookies(request.headers.get('cookie'))[sessionCookieName(request)];
  if (authEnabled(env) && token) {
    await env.DB!.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256Hex(token)).run();
  }
  return json({ ok: true }, 200, { 'set-cookie': clearCookie(sessionCookieName(request), request) });
}
