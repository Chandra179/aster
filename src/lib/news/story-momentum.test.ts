import assert from 'node:assert/strict';
import test from 'node:test';
import { firstReports, growthPoints, momentum, RISING_WINDOW_MS } from './story-momentum.ts';

const H = 3_600_000;
const NOWMS = Date.parse('2026-11-04T12:00:00Z');
const evs = (...hoursAgo: number[]) => hoursAgo.map((h) => ({ at: NOWMS - h * H }));

test('each outlet counts once, by its earliest post, oldest first; a bad date is left out', () => {
  const r = firstReports([
    { outlet: 'B', date: '2026-11-04T01:24:00Z' },
    { outlet: 'A', date: '2026-11-04T01:00:00Z' },
    { outlet: 'B', date: '2026-11-04T05:00:00Z' },
    { outlet: 'C', date: 'not a date' },
  ]);
  assert.deepEqual(r, [{ outlet: 'A', at: Date.parse('2026-11-04T01:00:00Z') }, { outlet: 'B', at: Date.parse('2026-11-04T01:24:00Z') }]);
  assert.deepEqual(firstReports([]), []);
});

test('rising: gained at least 2 outlets in the window, and at least half as many as before', () => {
  assert.equal(RISING_WINDOW_MS, 3 * H);
  assert.deepEqual(momentum(evs(10, 9, 8, 2.5, 1, 0.5), NOWMS), { rising: true, gained: 3, before: 3, total: 6 });
  assert.equal(momentum(evs(10, 9, 8, 7, 6, 5, 4, 1, 0.5), NOWMS).rising, false, '2 more on top of 7 is not half');
  assert.equal(momentum(evs(10, 9, 8, 7, 1, 0.5), NOWMS).rising, true, '2 more on top of 4 is half');
});

test('a story that only just started needs 3 outlets to be rising; 2 is new, not rising', () => {
  assert.equal(momentum(evs(1, 0.5), NOWMS).rising, false);
  assert.equal(momentum(evs(2, 1, 0.5), NOWMS).rising, true);
});

test('one new outlet, an old story and a story with no events are not rising', () => {
  assert.equal(momentum(evs(10, 9, 8, 0.5), NOWMS).rising, false);
  assert.equal(momentum(evs(20, 19, 18, 17), NOWMS).rising, false);
  assert.deepEqual(momentum([], NOWMS), { rising: false, gained: 0, before: 0, total: 0 });
});

test('a report dated in the future is not counted', () => {
  assert.equal(momentum([...evs(10, 9), { at: NOWMS + H }, { at: NOWMS + 2 * H }], NOWMS).total, 2);
});

test('growth points run from the first report to now and end at 1, 1', () => {
  assert.deepEqual(growthPoints([], NOWMS), []);
  assert.deepEqual(growthPoints(evs(4, 2, 0), NOWMS), [[0, 1 / 3], [0.5, 2 / 3], [1, 1], [1, 1]]);
  assert.deepEqual(growthPoints(evs(4, 2), NOWMS), [[0, 0.5], [0.5, 1], [1, 1]]);
});
