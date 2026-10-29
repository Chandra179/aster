import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchMe, fetchServerRead, pushPending } from './sync.ts';
import { recordChange, type PendingMap } from './read-state.ts';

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
