import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accountStorage, importGuest } from './account-storage.ts';
import { forAccount } from './account.ts';
import { loadMuted, loadMutePending, saveMuted, saveMutePending } from './muted.ts';
import {
  loadRead, loadPending, loadSaved, loadSavePending, saveRead, savePending, saveSaved,
  saveSavePending, setSyncedUser, type StorageLike,
} from './read-state.ts';
import { pushPending } from './sync.ts';

function memory(): StorageLike {
  const data = new Map<string, string>();
  return { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };
}
const at = Date.now();
const item = { title: 'Private', source: 'A', date: '2026-01-01' };
function seed(raw: StorageLike) {
  saveRead(raw, { a: at });
  saveSaved(raw, { a: { item, at } });
  saveMuted(raw, new Set(['A']));
  savePending(raw, { b: { read: false, at } });
  saveSavePending(raw, { b: { saved: false, at } });
  saveMutePending(raw, { B: { muted: false, at } });
}
function snapshot(s: StorageLike | null) {
  return [loadRead(s), loadSaved(s), loadMuted(s), loadPending(s), loadSavePending(s), loadMutePending(s)];
}

test('a legacy account survives cookie expiry without leaking snapshots or queues to guests or another login', () => {
  const raw = memory();
  seed(raw);
  setSyncedUser(raw, 'A');
  const before = snapshot(raw);
  for (const id of [null, 'B']) {
    if (id) importGuest(raw, id, {}, {}, {});
    assert.deepEqual(snapshot(accountStorage(raw, id).storage), snapshot(null));
  }
  assert.deepEqual(snapshot(accountStorage(raw, 'A').storage), before);
  assert.deepEqual(snapshot(accountStorage(raw, 'B').storage), snapshot(null));
});

test('anonymous snapshots move once to the first account, without adopting orphaned queues', () => {
  const raw = memory();
  seed(raw);
  importGuest(raw, 'A', {}, {}, {});
  const a = accountStorage(raw, 'A').storage;
  assert.deepEqual(loadPending(a), { a: { read: true, at } });
  assert.deepEqual(loadSavePending(a), { a: { saved: true, item, at } });
  assert.deepEqual(Object.keys(loadMutePending(a)), ['A']);
  assert.deepEqual(snapshot(accountStorage(raw, null).storage), snapshot(null));
  importGuest(raw, 'B', {}, {}, {});
  assert.deepEqual(snapshot(accountStorage(raw, 'B').storage), snapshot(null));
  assert.deepEqual(loadPending(a), { a: { read: true, at } });
});

test('importing guest mutes preserves a pending account unmute', () => {
  const raw = memory();
  const guest = accountStorage(raw, null).storage;
  const owner = accountStorage(raw, 'A').storage;
  saveMuted(guest, new Set(['Unmuted source', 'Guest source']));
  const unmute = { muted: false, at };
  saveMutePending(owner, { 'Unmuted source': unmute });

  importGuest(raw, 'A', {}, {}, loadMutePending(owner));

  const pending = loadMutePending(owner);
  assert.deepEqual(pending['Unmuted source'], unmute);
  assert.equal(pending['Guest source']?.muted, true);
  assert.deepEqual(loadMuted(guest), new Set());
});

test('a session change during sync keeps the unconfirmed batch queued and signals the page', async () => {
  let changed = false;
  const pending = { a: { read: true, at } };
  const requests: Headers[] = [];
  const scoped = forAccount('user:A', () => { changed = true; }, async (_, init) => {
    requests.push(new Headers(init?.headers));
    return new Response(null, { status: 401 });
  });
  assert.equal(await pushPending(pending, scoped), false);
  assert.equal(requests[0]?.get('x-aster-account'), 'user%3AA');
  assert.equal(requests[0]?.get('content-type'), 'application/json');
  assert.equal(changed, true);
  assert.deepEqual(Object.keys(pending), ['a']);
});
