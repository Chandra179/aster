import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeD1, skip } from '../test-support/test-db.ts';
import { giveBack, giveBackBoth, limitOf, take, takeBoth, utcDay } from './usage.ts';

const DAY = '2026-10-30';
const rows = (db: ReturnType<typeof fakeD1>['db']) => db.prepare('SELECT user_id, n FROM summary_usage ORDER BY user_id').all().map((r) => ({ ...r }));

test('limitOf takes a whole number above zero and otherwise the fallback', () => {
  assert.equal(limitOf('20', 10), 20);
  for (const bad of [undefined, '', '0', '-3', '2.5', 'many']) assert.equal(limitOf(bad, 10), 10);
});

test('utcDay is the UTC date', () => {
  assert.equal(utcDay(Date.UTC(2026, 9, 30, 23, 59)), '2026-10-30');
  assert.equal(utcDay(Date.UTC(2026, 9, 31, 0, 0)), '2026-10-31');
});

test('take counts up to the limit and then refuses without counting', { skip }, async () => {
  const { d1, db } = fakeD1();
  assert.deepEqual([await take(d1, 'summary_usage', DAY, 'u', 2), await take(d1, 'summary_usage', DAY, 'u', 2), await take(d1, 'summary_usage', DAY, 'u', 2)], [true, true, false]);
  assert.deepEqual(rows(db), [{ user_id: 'u', n: 2 }]);
  assert.equal(await take(d1, 'summary_usage', DAY, 'u', 0), false);
  assert.equal(await take(d1, 'summary_usage', '2026-10-31', 'u', 2), true);
});

test('giveBack returns a unit and never goes below zero', { skip }, async () => {
  const { d1, db } = fakeD1();
  await take(d1, 'summary_usage', DAY, 'u', 5);
  await giveBack(d1, 'summary_usage', DAY, 'u');
  await giveBack(d1, 'summary_usage', DAY, 'u');
  assert.deepEqual(rows(db), [{ user_id: 'u', n: 0 }]);
});

test('takeBoth names the limit that is used up, and a refused reader keeps their unit', { skip }, async () => {
  const { d1, db } = fakeD1();
  const limits = { user: 1, site: 2 };
  assert.equal(await takeBoth(d1, 'summary_usage', DAY, 'a', limits), null);
  assert.equal(await takeBoth(d1, 'summary_usage', DAY, 'a', limits), 'limit');
  assert.equal(await takeBoth(d1, 'summary_usage', DAY, 'b', limits), null);
  assert.equal(await takeBoth(d1, 'summary_usage', DAY, 'c', limits), 'site-limit');
  assert.deepEqual(rows(db), [{ user_id: '*', n: 2 }, { user_id: 'a', n: 1 }, { user_id: 'b', n: 1 }, { user_id: 'c', n: 0 }]);
  await giveBackBoth(d1, 'summary_usage', DAY, 'b');
  assert.deepEqual(rows(db), [{ user_id: '*', n: 1 }, { user_id: 'a', n: 1 }, { user_id: 'b', n: 0 }, { user_id: 'c', n: 0 }]);
});
