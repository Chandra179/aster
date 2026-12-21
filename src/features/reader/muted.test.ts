import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMutePending, clearConfirmedMutes, clearMuted, loadMutePending, loadMuted, MUTE_PENDING_KEY, MUTED_KEY, recordMute, saveMuted, saveMutePending, toggleMuted, type MutePendingMap } from './muted.ts';

const memory = (initial?: string) => {
  const data = new Map<string, string>(initial === undefined ? [] : [[MUTED_KEY, initial]]);
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
};

test('muted sources are saved and loaded again', () => {
  const store = memory();
  saveMuted(store, new Set(['Hacker News', 'Stripe']));
  assert.deepEqual([...loadMuted(store)].sort(), ['Hacker News', 'Stripe']);
});

test('missing, corrupt or wrongly shaped storage gives nothing muted', () => {
  assert.equal(loadMuted(null).size, 0);
  assert.equal(loadMuted(memory()).size, 0);
  assert.equal(loadMuted(memory('not json')).size, 0);
  assert.equal(loadMuted(memory('{"a":1}')).size, 0);
  assert.deepEqual([...loadMuted(memory('["A", 3, null, "B"]'))], ['A', 'B']);
});

test('storage that throws does not stop the page', () => {
  const broken = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('full'); } };
  assert.equal(loadMuted(broken).size, 0);
  assert.doesNotThrow(() => saveMuted(broken, new Set(['A'])));
});

test('toggling mutes a source, and again unmutes it, leaving the input alone', () => {
  const none = new Set<string>();
  const one = toggleMuted(none, 'A');
  assert.deepEqual([...one], ['A']);
  assert.equal(none.size, 0);
  assert.equal(toggleMuted(one, 'A').size, 0);
});

test('pending mute changes are kept, and the newest for a source wins', () => {
  const store = memory();
  const pending: MutePendingMap = {};
  recordMute(pending, 'A', true, 1);
  recordMute(pending, 'A', false, 2);
  recordMute(pending, 'B', true, 3);
  saveMutePending(store, pending);
  assert.deepEqual(loadMutePending(store), { A: { muted: false, at: 2 }, B: { muted: true, at: 3 } });
  assert.deepEqual(loadMutePending(memory('x')), {});
});

test('unconfirmed changes go on top of the server copy, and a change made again in flight stays pending', () => {
  const muted = new Set(['A', 'C']);
  applyMutePending(muted, { A: { muted: false, at: 5 }, B: { muted: true, at: 5 } });
  assert.deepEqual([...muted].sort(), ['B', 'C']);

  const pending: MutePendingMap = { A: { muted: true, at: 1 }, B: { muted: true, at: 9 } };
  clearConfirmedMutes(pending, [['A', 1], ['B', 4]]);
  assert.deepEqual(Object.keys(pending), ['B']);
});

test('signing out forgets muted sources and pending changes', () => {
  const data = new Map<string, string>([[MUTED_KEY, '["A"]'], [MUTE_PENDING_KEY, '{"A":{"muted":true,"at":1}}']]);
  const store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
  clearMuted(store);
  assert.equal(loadMuted(store).size, 0);
  assert.deepEqual(loadMutePending(store), {});
});
