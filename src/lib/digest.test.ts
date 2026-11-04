import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_SETTINGS, digestPeriod, lanesOf, parseSettings, pickSpread } from './digest.ts';

const at = (iso: string) => Date.parse(iso);

test('a daily digest covers yesterday, the same all day', () => {
  const a = digestPeriod('daily', at('2026-11-04T00:00:01Z'));
  const b = digestPeriod('daily', at('2026-11-04T23:59:59Z'));
  assert.deepEqual(a, b);
  assert.equal(a.start, at('2026-11-03T00:00:00Z'));
  assert.equal(a.end, at('2026-11-04T00:00:00Z'));
  assert.equal(a.key, 'd-2026-11-03');
  assert.equal(a.label, 'Tue 3 Nov');
});

test('a weekly digest covers the Monday to Sunday week before this one', () => {
  // 4 Nov 2026 is a Wednesday; this week began on Monday 2 Nov.
  const p = digestPeriod('weekly', at('2026-11-04T12:00:00Z'));
  assert.equal(p.start, at('2026-10-26T00:00:00Z'));
  assert.equal(p.end, at('2026-11-02T00:00:00Z'));
  assert.equal(p.key, 'w-2026-10-26');
  assert.equal(p.label, '26 Oct – 1 Nov');
  // On the Monday itself the week that just ended is covered; on Sunday the one before.
  assert.equal(digestPeriod('weekly', at('2026-11-02T00:00:00Z')).key, 'w-2026-10-26');
  assert.equal(digestPeriod('weekly', at('2026-11-01T23:59:59Z')).key, 'w-2026-10-19');
});

test('settings: unknown fields are ignored, wrong types are refused', () => {
  assert.deepEqual(parseSettings({}), DEFAULT_SETTINGS);
  assert.deepEqual(parseSettings({ cadence: 'weekly', environment: true, extra: 1 }), { ...DEFAULT_SETTINGS, cadence: 'weekly', environment: true });
  assert.equal(parseSettings({ cadence: 'hourly' }), null);
  assert.equal(parseSettings({ news: 'yes' }), null);
  assert.deepEqual(parseSettings({ news: false }, { ...DEFAULT_SETTINGS, environment: true }), { ...DEFAULT_SETTINGS, news: false, environment: true });
});

test('a weekly digest lists no lanes; a daily one lists the chosen ones in order', () => {
  assert.deepEqual(lanesOf({ ...DEFAULT_SETTINGS, cadence: 'weekly', environment: true }), []);
  assert.deepEqual(lanesOf({ ...DEFAULT_SETTINGS, environment: true, invention: true }), ['news', 'environment', 'invention']);
  assert.deepEqual(lanesOf({ ...DEFAULT_SETTINGS, news: false }), []);
});

test('pickSpread takes one outlet at a time and keeps the newest-first order', () => {
  const posts = [
    { source: 'A', id: 1 }, { source: 'A', id: 2 }, { source: 'A', id: 3 },
    { source: 'B', id: 4 }, { source: 'C', id: 5 }, { source: 'B', id: 6 },
  ];
  assert.deepEqual(pickSpread(posts, 4).map((p) => p.id), [1, 2, 4, 5]);
  assert.deepEqual(pickSpread(posts, 10).map((p) => p.id), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(pickSpread([], 3), []);
});
