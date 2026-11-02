import test from 'node:test';
import assert from 'node:assert/strict';
import { AWAY_MS, isNewSince, loadVisit, nextVisit, saveVisit, VISIT_KEY } from './visit.ts';

const memory = (initial?: string) => {
  const data = new Map<string, string>(initial === undefined ? [] : [[VISIT_KEY, initial]]);
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
};

test('the first visit has nothing to compare with', () => {
  assert.deepEqual(nextVisit(null, 1000), { seen: 1000, since: null });
});

test('a reload or a quick return keeps the start of "new", and a long gap moves it to when the visitor was last here', () => {
  assert.deepEqual(nextVisit({ seen: 1000, since: 500 }, 1000 + AWAY_MS - 1), { seen: 1000 + AWAY_MS - 1, since: 500 });
  assert.deepEqual(nextVisit({ seen: 1000, since: 500 }, 1000 + AWAY_MS), { seen: 1000 + AWAY_MS, since: 1000 });
  assert.deepEqual(nextVisit({ seen: 1000, since: null }, 1000 + AWAY_MS), { seen: 1000 + AWAY_MS, since: 1000 });
});

test('a post is new when it is dated after the start, and nothing is new on a first visit', () => {
  assert.equal(isNewSince(1000, new Date(2000).toISOString()), true);
  assert.equal(isNewSince(1000, new Date(1000).toISOString()), false);
  assert.equal(isNewSince(1000, new Date(500).toISOString()), false);
  assert.equal(isNewSince(1000, 'not a date'), false);
  assert.equal(isNewSince(null, new Date(2000).toISOString()), false);
});

test('the visit is saved and loaded, and bad storage counts as a first visit', () => {
  const store = memory();
  saveVisit(store, { seen: 5, since: null });
  assert.deepEqual(loadVisit(store), { seen: 5, since: null });
  saveVisit(store, { seen: 9, since: 5 });
  assert.deepEqual(loadVisit(store), { seen: 9, since: 5 });
  assert.equal(loadVisit(null), null);
  assert.equal(loadVisit(memory('nope')), null);
  assert.equal(loadVisit(memory('{"seen":"x"}')), null);
  assert.doesNotThrow(() => saveVisit({ getItem: () => null, setItem: () => { throw new Error('full'); } }, { seen: 1, since: null }));
});
