import test from 'node:test';
import assert from 'node:assert/strict';
import { loadMuted, MUTED_KEY, saveMuted, toggleMuted } from './muted.ts';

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
