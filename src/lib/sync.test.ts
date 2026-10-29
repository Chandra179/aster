import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchMe, fetchServerRead, fetchServerState, pushPending } from './sync.ts';
import { recordChange, recordSave, type PendingMap, type SavePendingMap } from './read-state.ts';

const asFetch = (fn: (url: string, init?: RequestInit) => Promise<Response>) => fn as unknown as typeof fetch;

test('fetchMe treats a missing or failing endpoint as signed out', async () => {
  assert.deepEqual(await fetchMe(asFetch(async () => new Response('', { status: 404 }))), { authEnabled: false, user: null });
  assert.deepEqual(await fetchMe(asFetch(async () => { throw new Error('offline'); })), { authEnabled: false, user: null });
  const me = await fetchMe(asFetch(async () => Response.json({ authEnabled: true, user: { id: 'u', name: 'A', picture: null } })));
  assert.equal(me.user?.id, 'u');
});

test('fetchServerRead returns the read map, or null when it cannot', async () => {
  assert.deepEqual(await fetchServerRead(asFetch(async () => Response.json({ read: { a: 1 } }))), { a: 1 });
  assert.equal(await fetchServerRead(asFetch(async () => new Response('', { status: 401 }))), null);
});

test('pushPending sends batches of 500 and clears only what was confirmed', async () => {
  const pending: PendingMap = {};
  for (let i = 0; i < 1200; i++) recordChange(pending, `l${i}`, true, 1);
  const sizes: number[] = [];
  const ok = await pushPending(pending, asFetch(async (_url, init) => {
    sizes.push(JSON.parse(String(init?.body)).changes.length);
    return Response.json({ ok: true });
  }));
  assert.equal(ok, true);
  assert.deepEqual(sizes, [500, 500, 200]);
  assert.deepEqual(pending, {});
});

test('pushPending stops at a failed batch and keeps the rest pending', async () => {
  const pending: PendingMap = {};
  for (let i = 0; i < 700; i++) recordChange(pending, `l${i}`, true, 1);
  let calls = 0;
  const ok = await pushPending(pending, asFetch(async () => (++calls === 1 ? Response.json({ ok: true }) : new Response('', { status: 500 }))));
  assert.equal(ok, false);
  assert.equal(Object.keys(pending).length, 200, 'the second batch stays pending');
});

test('fetchServerState returns read and saved, with empty defaults', async () => {
  const item = { source: 'S', title: 'T', date: 'D' };
  assert.deepEqual(await fetchServerState(asFetch(async () => Response.json({ read: { a: 1 }, saved: { b: { at: 2, item } } }))), {
    read: { a: 1 },
    saved: { b: { at: 2, item } },
  });
  assert.deepEqual(await fetchServerState(asFetch(async () => Response.json({}))), { read: {}, saved: {} });
  assert.equal(await fetchServerState(asFetch(async () => new Response('', { status: 401 }))), null);
});

test('pushPending sends saves too, and clears only the confirmed ones', async () => {
  const pending: PendingMap = {};
  const saves: SavePendingMap = {};
  recordChange(pending, 'r', true, 1);
  recordSave(saves, 's1', true, { source: 'S', title: 'T', date: 'D' }, 1);
  recordSave(saves, 's2', false, undefined, 1);
  const bodies: { changes: unknown[]; saves?: unknown[] }[] = [];
  const ok = await pushPending(pending, asFetch(async (_u, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return Response.json({ ok: true });
  }), saves);
  assert.equal(ok, true);
  assert.equal(bodies.length, 2);
  assert.equal(bodies[1].saves?.length, 2);
  assert.deepEqual([pending, saves], [{}, {}]);

  recordSave(saves, 's3', false, undefined, 1);
  assert.equal(await pushPending({}, asFetch(async () => new Response('', { status: 500 })), saves), false);
  assert.deepEqual(Object.keys(saves), ['s3']);
});

test('fetchMe passes along the read and saved posts the server sent with the user', async () => {
  const me = await fetchMe(asFetch(async () => Response.json({ authEnabled: true, user: { id: 'u', name: 'A', picture: null }, state: { read: { 'https://a.example/1': 5 } } })));
  assert.deepEqual(me.state, { read: { 'https://a.example/1': 5 }, saved: {} });
  const out = await fetchMe(asFetch(async () => Response.json({ authEnabled: true, user: null, state: { read: { x: 1 } } })));
  assert.equal(out.state, undefined, 'no state for a signed-out visitor');
});
