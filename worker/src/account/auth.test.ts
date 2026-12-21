import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { handleCallback, handleLogin, handleLogout, pkceChallenge, safeNext, sessionCookieName, verifyIdTokenClaims, type AuthEnv } from './auth.ts';
import { endlessUpload } from '../test-support/test-upload.ts';
import { MAX_MUTED, MAX_SAVED, handleGetState, handleMeWithState, handlePostState, parseChanges, parseMutes, parseSaves } from './state.ts';
import { parseCookies, serializeCookie } from '../platform/http.ts';
import { fakeD1, skip } from '../test-support/test-db.ts';

const ORIGIN = 'https://site.example';
const NOW = Date.UTC(2026, 9, 29, 12);
const envWith = (d1: D1Database): AuthEnv => ({ DB: d1, GOOGLE_CLIENT_ID: 'client-id', GOOGLE_CLIENT_SECRET: 'client-secret' });

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const idToken = (claims: Record<string, unknown>) => `${b64({ alg: 'RS256' })}.${b64(claims)}.sig`;
const claimsFor = (nonce: string, over: Record<string, unknown> = {}) => ({
  iss: 'https://accounts.google.com',
  aud: 'client-id',
  exp: Math.floor(NOW / 1000) + 3600,
  sub: 'google-user-1',
  name: 'Ada Lovelace',
  picture: 'https://lh3.example/a.png',
  nonce,
  ...over,
});

function cookieOf(res: Response, name: string): string | undefined {
  const all = res.headers.getSetCookie().map((c) => c.split(';')[0]);
  return all.find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1);
}

// Runs login then callback with a fake Google, and returns the session cookie header.
async function signIn(env: AuthEnv, over: Record<string, unknown> = {}, stateOverride?: string) {
  const login = await handleLogin(new Request(`${ORIGIN}/auth/login`), env);
  const location = new URL(login.headers.get('location')!);
  const state = location.searchParams.get('state')!;
  const oauth = cookieOf(login, 'oauth')!;
  const nonce = oauth.split('.')[2];
  const fetcher = async () => Response.json({ id_token: idToken(claimsFor(nonce, over)) });
  const res = await handleCallback(
    new Request(`${ORIGIN}/auth/callback?code=abc&state=${stateOverride ?? state}`, { headers: { cookie: `oauth=${oauth}` } }),
    env,
    fetcher,
    NOW,
  );
  const session = cookieOf(res, '__Host-session');
  return { res, cookie: session ? `__Host-session=${session}` : '' };
}

const get = (path: string, cookie = '') => new Request(`${ORIGIN}${path}`, { headers: cookie ? { cookie } : {} });
const post = (path: string, body: unknown, cookie = '', headers: Record<string, string> = {}) =>
  new Request(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...headers },
    body: JSON.stringify(body),
  });

test('PKCE challenge matches the RFC 7636 example', async () => {
  assert.equal(
    await pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'),
    'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
  );
});

test('id_token claims: accepts a good token, rejects wrong issuer, audience, nonce, expiry', () => {
  const ctx = { clientId: 'client-id', nonce: 'n1', now: NOW };
  assert.equal(verifyIdTokenClaims(claimsFor('n1'), ctx).sub, 'google-user-1');
  assert.throws(() => verifyIdTokenClaims(claimsFor('n1', { iss: 'https://evil.example' }), ctx), /issuer/);
  assert.throws(() => verifyIdTokenClaims(claimsFor('n1', { aud: 'other' }), ctx), /audience/);
  assert.throws(() => verifyIdTokenClaims(claimsFor('n2'), ctx), /nonce/);
  assert.throws(() => verifyIdTokenClaims(claimsFor('n1', { exp: Math.floor(NOW / 1000) - 1 }), ctx), /expired/);
  assert.throws(() => verifyIdTokenClaims(claimsFor('n1', { sub: '' }), ctx), /subject/);
});

test('cookies round trip and are HttpOnly', () => {
  assert.deepEqual(parseCookies('a=1; b=two=2'), { a: '1', b: 'two=2' });
  const c = serializeCookie('session', 'tok', { maxAge: 60, secure: true });
  assert.match(c, /HttpOnly/);
  assert.match(c, /Secure/);
  assert.match(c, /SameSite=Lax/);
});

test('without configuration sign-in reports itself as off', async () => {
  const me = await (await handleMeWithState(get('/api/me'), {})).json();
  assert.deepEqual(me, { authEnabled: false, user: null });
  assert.equal((await handleLogin(get('/auth/login'), {})).status, 503);
});

test('login redirects to Google with PKCE, state and a path-scoped HttpOnly cookie', async () => {
  const res = await handleLogin(get('/auth/login'), envWith({} as D1Database));
  assert.equal(res.status, 302);
  const url = new URL(res.headers.get('location')!);
  assert.equal(url.origin + url.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(url.searchParams.get('client_id'), 'client-id');
  assert.equal(url.searchParams.get('redirect_uri'), `${ORIGIN}/auth/callback`);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('scope'), 'openid profile');
  const cookie = res.headers.getSetCookie()[0];
  assert.match(cookie, /^oauth=/);
  assert.match(cookie, /Path=\/auth/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
});

test('sign-in creates the user and a session, and /api/me recognises the cookie', { skip }, async () => {
  const { d1, db } = fakeD1();
  const env = envWith(d1);
  const { res, cookie } = await signIn(env);
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/');
  assert.ok(cookie);
  const sessionCookie = res.headers.getSetCookie().find((c) => c.startsWith('__Host-session='))!;
  assert.match(sessionCookie, /HttpOnly/);

  const rows = db.prepare('SELECT token_hash FROM sessions').all() as { token_hash: string }[];
  assert.equal(rows.length, 1);
  assert.ok(!cookie.includes(rows[0].token_hash), 'only a hash of the token is stored');

  const me = (await (await handleMeWithState(get('/api/me', cookie), env, NOW)).json()) as { user: { name: string } };
  assert.equal(me.user.name, 'Ada Lovelace');
  assert.equal((await (await handleMeWithState(get('/api/me'), env, NOW)).json() as { user: unknown }).user, null);
});

test('state requests from stale tabs cannot read or mutate the new session', { skip }, async () => {
  const { d1 } = fakeD1();
  const env = envWith(d1);
  const { cookie } = await signIn(env);
  const request = get('/api/state', cookie);
  request.headers.set('x-aster-account', 'previous-user');
  assert.equal((await handleGetState(request, env, NOW)).status, 401);
  const changes = [{ link: 'https://example.com/private', read: true, at: NOW }];
  const write = post('/api/state', { changes }, cookie, { 'x-aster-account': 'previous-user' });
  assert.equal((await handlePostState(write, env, NOW)).status, 401);
  const me = await handleMeWithState(get('/api/me', cookie), env, NOW);
  const { user } = await me.json() as { user: { id: string } };
  request.headers.set('x-aster-account', encodeURIComponent(user.id));
  const state = await handleGetState(request, env, NOW);
  assert.equal(state.status, 200);
  assert.deepEqual((await state.json() as { read: object }).read, {});
});

test('signing in twice with the same Google account keeps one user', { skip }, async () => {
  const { d1, db } = fakeD1();
  const env = envWith(d1);
  await signIn(env);
  await signIn(env, { name: 'Ada L.' });
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n, 1);
  assert.equal((db.prepare('SELECT name FROM users').get() as { name: string }).name, 'Ada L.');
});

test('a callback with the wrong state, wrong nonce or no cookie is rejected and creates no session', async () => {
  const prepare = mock.fn(() => { throw new Error('unexpected database access'); });
  const env = envWith({ prepare } as unknown as D1Database);
  const failed = (res: Response) => {
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/?signin=failed');
    assert.ok(!res.headers.getSetCookie().some((c) => c.startsWith('__Host-session=') && !c.includes('Max-Age=0')), 'no session cookie');
  };
  failed((await signIn(env, {}, 'forged')).res);
  failed((await signIn(env, { nonce: 'forged' })).res);
  failed(await handleCallback(get('/auth/callback?code=abc&state=x'), env, async () => Response.json({}), NOW));
  assert.equal(prepare.mock.callCount(), 0);
});

test('a database failure during sign-in sends the visitor back with the banner flag', async () => {
  const broken = {
    prepare() {
      throw new Error('no such table: users');
    },
  } as unknown as D1Database;
  const { res } = await signIn(envWith(broken));
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/?signin=failed');
});

test('an expired session no longer signs in', { skip }, async () => {
  const { d1 } = fakeD1();
  const env = envWith(d1);
  const { cookie } = await signIn(env);
  const { getSessionUser } = await import('./auth.ts');
  assert.ok(await getSessionUser(get('/api/me', cookie), env, NOW + 29 * 24 * 3600 * 1000));
  assert.equal(await getSessionUser(get('/api/me', cookie), env, NOW + 31 * 24 * 3600 * 1000), null);
});

test('logout deletes the session on the server', { skip }, async () => {
  const { d1, db } = fakeD1();
  const env = envWith(d1);
  const { cookie } = await signIn(env);
  assert.equal((await handleLogout(get('/auth/logout', cookie), env)).status, 403, 'GET is not allowed');
  const res = await handleLogout(post('/auth/logout', {}, cookie), env);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('set-cookie')!, /Max-Age=0/);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM sessions').get() as { n: number }).n, 0);
  assert.equal(((await (await handleMeWithState(get('/api/me', cookie), env)).json()) as { user: unknown }).user, null);
  assert.equal((await handleLogout(post('/auth/logout', {}, cookie, { origin: 'https://evil.example' }), env)).status, 403);
});

test('parseChanges validates the body and clamps future times', () => {
  assert.deepEqual(parseChanges({ changes: [{ link: 'https://a/1', read: true, at: NOW + 99999 }] }, NOW), [
    { link: 'https://a/1', read: true, at: NOW },
  ]);
  assert.throws(() => parseChanges({}, NOW), /list/);
  assert.throws(() => parseChanges({ changes: [{ link: '', read: true, at: 1 }] }, NOW), /link/);
  assert.throws(() => parseChanges({ changes: [{ link: 'https://a/x', read: 'yes', at: 1 }] }, NOW), /read/);
  assert.throws(() => parseChanges({ changes: [{ link: 'https://a/x', read: true, at: 'now' }] }, NOW), /time/);
  assert.throws(() => parseChanges({ changes: Array(501).fill({ link: 'https://a/x', read: true, at: 1 }) }, NOW), /at most/);
});

test('state: needs a session, then saves and returns read posts per user', { skip }, async () => {
  const { d1 } = fakeD1();
  const env = envWith(d1);
  assert.equal((await handleGetState(get('/api/state'), env, NOW)).status, 401);
  assert.equal((await handlePostState(post('/api/state', { changes: [] }), env, NOW)).status, 401);

  const { cookie } = await signIn(env);
  const saved = await handlePostState(
    post('/api/state', { changes: [{ link: 'https://a/1', read: true, at: NOW - 2000 }, { link: 'https://a/2', read: true, at: NOW - 1000 }] }, cookie),
    env,
    NOW,
  );
  assert.deepEqual(await saved.json(), { ok: true, saved: 2 });
  const read = ((await (await handleGetState(get('/api/state', cookie), env, NOW)).json()) as { read: Record<string, number> }).read;
  assert.deepEqual(read, { 'https://a/1': NOW - 2000, 'https://a/2': NOW - 1000 });

  // A different account sees nothing.
  const other = await signIn(env, { sub: 'google-user-2' });
  const none = ((await (await handleGetState(get('/api/state', other.cookie), env, NOW)).json()) as { read: object }).read;
  assert.deepEqual(none, {});
});

test('state: the newest write wins, unread removes, and old rows expire', { skip }, async () => {
  const { d1, db } = fakeD1();
  const env = envWith(d1);
  const { cookie } = await signIn(env);
  const send = (changes: unknown[], now = NOW) => handlePostState(post('/api/state', { changes }, cookie), env, now);
  const readNow = async (now = NOW) =>
    ((await (await handleGetState(get('/api/state', cookie), env, now)).json()) as { read: Record<string, number> }).read;

  await send([{ link: 'https://a/L', read: true, at: NOW - 1000 }]);
  await send([{ link: 'https://a/L', read: false, at: NOW - 3000 }]); // older write is ignored
  assert.deepEqual(await readNow(), { 'https://a/L': NOW - 1000 });
  await send([{ link: 'https://a/L', read: false, at: NOW - 500 }]); // newer unread wins
  assert.deepEqual(await readNow(), {});

  await send([{ link: 'https://a/OLD', read: true, at: NOW - 400 * 24 * 3600 * 1000 }], NOW - 400 * 24 * 3600 * 1000 + 1);
  await send([{ link: 'https://a/NEW', read: true, at: NOW }]);
  assert.deepEqual(Object.keys(await readNow()), ['https://a/NEW']);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM article_state WHERE article_link = 'https://a/OLD'").get() as { n: number }).n, 0);
});

test('parseSaves validates the list and requires an item snapshot for a save', () => {
  const item = { source: 'Netflix', title: 'T', date: '2026-10-28T00:00:00Z' };
  assert.deepEqual(parseSaves({ changes: [] }, NOW), []);
  assert.deepEqual(parseSaves({ saves: [{ link: 'https://a/L', saved: true, at: NOW + 5, item }] }, NOW), [{ link: 'https://a/L', saved: true, at: NOW, item }]);
  assert.deepEqual(parseSaves({ saves: [{ link: 'https://a/L', saved: false, at: 1 }] }, NOW), [{ link: 'https://a/L', saved: false, at: 1 }]);
  assert.throws(() => parseSaves({ saves: 'x' }, NOW), /list/);
  assert.throws(() => parseSaves({ saves: [{ link: 'https://a/L', saved: true, at: 1 }] }, NOW), /item/);
  assert.throws(() => parseSaves({ saves: [{ link: 'https://a/L', saved: 'yes', at: 1, item }] }, NOW), /saved/);
});

test('state: saved posts sync, newest save wins, survive pruning and are independent of read', { skip }, async () => {
  const { d1, db } = fakeD1();
  const env = envWith(d1);
  const { cookie } = await signIn(env);
  const item = { source: 'Netflix', title: 'T', date: '2026-10-28T00:00:00Z' };
  const send = (body: unknown, now = NOW) => handlePostState(post('/api/state', body, cookie), env, now);
  const state = async (now = NOW) =>
    (await (await handleGetState(get('/api/state', cookie), env, now)).json()) as { read: Record<string, number>; saved: Record<string, { at: number; item: unknown }> };

  await send({ changes: [], saves: [{ link: 'https://a/L', saved: true, at: NOW - 1000, item }] });
  assert.deepEqual((await state()).saved, { 'https://a/L': { at: NOW - 1000, item } });
  await send({ changes: [], saves: [{ link: 'https://a/L', saved: false, at: NOW - 3000 }] }); // older unsave ignored
  assert.deepEqual(Object.keys((await state()).saved), ['https://a/L']);

  // A read change on the same post neither removes the save nor is blocked by it.
  await send({ changes: [{ link: 'https://a/L', read: true, at: NOW - 2000 }] });
  const both = await state();
  assert.deepEqual(both.read, { 'https://a/L': NOW - 2000 });
  assert.deepEqual(Object.keys(both.saved), ['https://a/L']);

  await send({ changes: [], saves: [{ link: 'https://a/L', saved: false, at: NOW - 500 }] });
  assert.deepEqual((await state()).saved, {});
  assert.deepEqual((await state()).read, { 'https://a/L': NOW - 2000 });

  // A save older than a year is still kept when the same user writes later.
  const old = NOW - 400 * 24 * 3600 * 1000;
  await send({ changes: [], saves: [{ link: 'https://a/KEEP', saved: true, at: old, item }] }, old + 1);
  await send({ changes: [{ link: 'https://a/X', read: true, at: NOW }] });
  assert.deepEqual(Object.keys((await state()).saved), ['https://a/KEEP']);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM article_state WHERE article_link = 'https://a/KEEP'").get() as { n: number }).n, 1);
});

test('state: rejects bad bodies, wrong content type and cross-origin posts', { skip }, async () => {
  const { d1 } = fakeD1();
  const env = envWith(d1);
  const { cookie } = await signIn(env);
  assert.equal((await handlePostState(post('/api/state', { nope: 1 }, cookie), env, NOW)).status, 400);
  const notJson = new Request(`${ORIGIN}/api/state`, { method: 'POST', headers: { cookie, 'content-type': 'text/plain' }, body: '{}' });
  assert.equal((await handlePostState(notJson, env, NOW)).status, 403);
  assert.equal((await handlePostState(post('/api/state', { changes: [] }, cookie, { origin: 'https://evil.example' }), env, NOW)).status, 403);
  const broken = new Request(`${ORIGIN}/api/state`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: '{oops' });
  assert.equal((await handlePostState(broken, env, NOW)).status, 400);
});

test('links must be http(s): other schemes are rejected', () => {
  const item = { source: 'S', title: 'T', date: 'd' };
  assert.throws(() => parseChanges({ changes: [{ link: 'javascript:alert(1)', read: true, at: 1 }] }, NOW), /link/);
  assert.throws(() => parseSaves({ saves: [{ link: 'data:text/html,x', saved: true, at: 1, item }] }, NOW), /link/);
  assert.throws(() => parseSaves({ saves: [{ link: 'not a url', saved: false, at: 1 }] }, NOW), /link/);
  assert.equal(parseSaves({ saves: [{ link: 'http://a/1', saved: false, at: 1 }] }, NOW).length, 1);
});

test('state: a user cannot hold more than MAX_SAVED saved posts', { skip }, async () => {
  const { d1, db } = fakeD1();
  const env = envWith(d1);
  const { cookie } = await signIn(env);
  const item = { source: 'S', title: 'T', date: 'd' };
  const userId = (db.prepare('SELECT id FROM users').get() as { id: string }).id;
  const ins = db.prepare('INSERT INTO article_state (user_id, article_link, archived_at, updated_at, archived_updated_at, archived_item) VALUES (?, ?, 1, 0, 1, ?)');
  for (let i = 0; i < MAX_SAVED; i++) ins.run(userId, `https://a/${i}`, JSON.stringify(item));
  const full = await handlePostState(post('/api/state', { changes: [], saves: [{ link: 'https://a/new', saved: true, at: NOW - 1, item }] }, cookie), env, NOW);
  assert.equal(full.status, 400);
  const unsave = await handlePostState(post('/api/state', { changes: [], saves: [{ link: 'https://a/1', saved: false, at: NOW - 1 }] }, cookie), env, NOW);
  assert.equal(unsave.status, 200);
});

test('session cookie uses the __Host- prefix on https and a plain name on http', { skip }, async () => {
  const { d1 } = fakeD1();
  const env = envWith(d1);
  const { res } = await signIn(env);
  const c = res.headers.getSetCookie().find((x) => x.startsWith('__Host-session='))!;
  assert.match(c, /Secure/);
  assert.match(c, /Path=\//);
  assert.doesNotMatch(c, /Domain=/);
  assert.equal(sessionCookieName(new Request('http://127.0.0.1:8787/')), 'session');
});

test('SITE_ORIGIN pins the redirect uri, otherwise the request origin is used', { skip }, async () => {
  const { d1 } = fakeD1();
  const base = envWith(d1);
  const redirectOf = async (env: AuthEnv) =>
    new URL((await handleLogin(new Request(`${ORIGIN}/auth/login`), env)).headers.get('location')!).searchParams.get('redirect_uri');
  assert.equal(await redirectOf(base), `${ORIGIN}/auth/callback`);
  assert.equal(await redirectOf({ ...base, SITE_ORIGIN: 'https://aster.example/' }), 'https://aster.example/auth/callback');
});

test('only https profile pictures are kept', () => {
  const ctx = { clientId: 'client-id', nonce: 'n1', now: NOW };
  assert.equal(verifyIdTokenClaims(claimsFor('n1', { picture: 'javascript:alert(1)' }), ctx).picture, null);
  assert.equal(verifyIdTokenClaims(claimsFor('n1', { picture: 'http://x/a.png' }), ctx).picture, null);
  assert.equal(verifyIdTokenClaims(claimsFor('n1'), ctx).picture, 'https://lh3.example/a.png');
});

test('state: an upload that never ends is refused after a bounded read, and a normal batch of saves still fits', { skip }, async () => {
  const { d1, db } = fakeD1();
  const env = envWith(d1);
  const { cookie } = await signIn(env);
  const { seen, request } = endlessUpload(`${ORIGIN}/api/state`, { 'content-type': 'application/json', cookie });
  const res = await handlePostState(request, env, NOW);
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: 'body too large' });
  assert.equal(seen.cancelled, true);
  assert.ok(seen.pulled <= 800, `read ${seen.pulled} KB of an endless body`);

  // The largest batch the page sends is 500 saves; with titles in a script that takes 3 bytes a character it must still go through.
  const item = { source: 'Asahi', title: '見出し'.repeat(60), date: '2026-10-28T00:00:00Z' };
  const saves = Array.from({ length: 500 }, (_, i) => ({ link: `https://news.example/${'x'.repeat(80)}/${i}`, saved: true, at: NOW - i, item }));
  const batch = post('/api/state', { changes: [], saves }, cookie);
  assert.ok(new TextEncoder().encode(JSON.stringify({ changes: [], saves })).length > 256 * 1024, 'bigger than a plain 256 KiB cap, so the test means something');
  assert.equal((await handlePostState(batch, env, NOW)).status, 200);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM article_state WHERE archived_at IS NOT NULL').get() as { n: number }).n, 500);
});

test('safeNext only lets the home page with a query string through', () => {
  assert.equal(safeNext('/?news=1&story=Port%20strike&summarise=1'), '/?news=1&story=Port%20strike&summarise=1');
  assert.equal(safeNext('/'), '/');
  for (const bad of ['', null, undefined, 'https://evil.example/', '//evil.example/', '/\\evil.example', '/api/state', '/auth/logout', '/?x=1\n', 'javascript:alert(1)', '/' + 'a'.repeat(1300)]) {
    assert.equal(safeNext(bad as string), '/', String(bad));
  }
});

test('signing in from a story page comes back to that page, and a tampered return path goes to the home page', async () => {
  const env = envWith(fakeD1().d1);
  const back = async (next: string | null, tamper = false) => {
    const login = await handleLogin(new Request(`${ORIGIN}/auth/login${next === null ? '' : `?next=${encodeURIComponent(next)}`}`), env);
    const state = new URL(login.headers.get('location')!).searchParams.get('state')!;
    let oauth = cookieOf(login, 'oauth')!;
    const nonce = oauth.split('.')[2];
    if (tamper) oauth = `${oauth.split('.').slice(0, 3).join('.')}.${Buffer.from('//evil.example/').toString('base64url')}`;
    const res = await handleCallback(
      new Request(`${ORIGIN}/auth/callback?code=abc&state=${state}`, { headers: { cookie: `oauth=${oauth}` } }),
      env,
      async () => Response.json({ id_token: idToken(claimsFor(nonce)) }),
      NOW,
    );
    return res.headers.get('location');
  };
  assert.equal(await back('/?news=1&story=Port%20strike&summarise=1'), '/?news=1&story=Port%20strike&summarise=1');
  assert.equal(await back(null), '/');
  assert.equal(await back('https://evil.example/'), '/');
  assert.equal(await back('/?news=1', true), '/', 'a cookie that was changed is not followed');
});

test('mutes: parseMutes checks its input and clamps the time', () => {
  assert.deepEqual(parseMutes({}, NOW), []);
  assert.deepEqual(parseMutes({ mutes: [{ source: 'Hacker News', muted: true, at: NOW + 99999 }] }, NOW), [{ source: 'Hacker News', muted: true, at: NOW }]);
  assert.throws(() => parseMutes({ mutes: 'x' }, NOW));
  assert.throws(() => parseMutes({ mutes: [{ source: '', muted: true, at: 1 }] }, NOW));
  assert.throws(() => parseMutes({ mutes: [{ source: 'A'.repeat(101), muted: true, at: 1 }] }, NOW));
  assert.throws(() => parseMutes({ mutes: [{ source: 'A', muted: 'yes', at: 1 }] }, NOW));
  assert.throws(() => parseMutes({ mutes: [{ source: 'A', muted: true, at: 0 }] }, NOW));
});

test('mutes: the newest change wins, an unmute removes it, and each account has its own list', { skip }, async () => {
  const { d1 } = fakeD1();
  const env = envWith(d1);
  const { cookie } = await signIn(env);
  const send = (mutes: unknown[], c = cookie) => handlePostState(post('/api/state', { changes: [], mutes }, c), env, NOW);
  const mutedNow = async (c = cookie) => ((await (await handleGetState(get('/api/state', c), env, NOW)).json()) as { muted: string[] }).muted;

  await send([{ source: 'Hacker News', muted: true, at: NOW - 1000 }, { source: 'Stripe', muted: true, at: NOW - 1000 }]);
  assert.deepEqual(await mutedNow(), ['Hacker News', 'Stripe']);
  await send([{ source: 'Stripe', muted: false, at: NOW - 3000 }]); // older unmute is ignored
  assert.deepEqual(await mutedNow(), ['Hacker News', 'Stripe']);
  await send([{ source: 'Stripe', muted: false, at: NOW - 500 }]); // newer unmute wins
  assert.deepEqual(await mutedNow(), ['Hacker News']);

  const me = (await (await handleMeWithState(get('/api/me', cookie), env, NOW)).json()) as { state: { muted: string[] } };
  assert.deepEqual(me.state.muted, ['Hacker News'], 'sent along with the user');

  const other = await signIn(env, { sub: 'google-user-2' });
  assert.deepEqual(await mutedNow(other.cookie), []);
});

test('mutes: a list longer than the limit is refused', { skip }, async () => {
  const { d1 } = fakeD1();
  const env = envWith(d1);
  const { cookie } = await signIn(env);
  const many = (from: number, n: number) => Array.from({ length: n }, (_, i) => ({ source: `S${from + i}`, muted: true, at: NOW - 1000 }));
  assert.equal((await handlePostState(post('/api/state', { changes: [], mutes: many(0, 200) }, cookie), env, NOW)).status, 200);
  assert.equal(MAX_MUTED, 200);
  assert.equal((await handlePostState(post('/api/state', { changes: [], mutes: many(200, 1) }, cookie), env, NOW)).status, 400);
});
