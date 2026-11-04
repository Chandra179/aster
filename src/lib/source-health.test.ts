import assert from 'node:assert/strict';
import test from 'node:test';
import { ago, counts, healthRow, rollUp, sortRows } from './source-health.ts';

const NOW = Date.parse('2026-11-04T12:00:00Z');
const h = (n: number) => NOW - n * 3_600_000;
const D = 86_400_000;

test('an outlet is failing only when every feed it has failed', () => {
  assert.deepEqual(rollUp(2, []), { ok: null, checkedAt: null });
  assert.equal(rollUp(2, [{ ok: 0, error: 'HTTP 404', checked_at: '2026-11-04T10:00:00Z' }]).ok, true, 'the second feed is unread, so one failure is not all');
  const both = rollUp(2, [{ ok: 0, error: 'HTTP 404', checked_at: '2026-11-04T10:00:00Z' }, { ok: 0, error: 'x', checked_at: '2026-11-04T11:00:00Z' }]);
  assert.equal(both.ok, false);
  assert.equal(both.error, 'HTTP 404');
  assert.equal(both.checkedAt, '2026-11-04T11:00:00Z');
  assert.equal(rollUp(2, [{ ok: 1, checked_at: '2026-11-04T10:00:00Z' }, { ok: 0, error: 'x', checked_at: '2026-11-04T11:00:00Z' }]).ok, true);
});

test('status: waiting, failing, quiet, reading', () => {
  const ok = { ok: true as const, checkedAt: '2026-11-04T11:00:00Z' };
  assert.equal(healthRow('A', 'Tech', { ok: null, checkedAt: null }, [], NOW).status, 'waiting');
  assert.equal(healthRow('A', 'Tech', { ok: false, error: 'HTTP 500', checkedAt: ok.checkedAt }, [h(1)], NOW).status, 'failing');
  assert.equal(healthRow('A', 'Tech', ok, [], NOW).status, 'quiet');
  assert.equal(healthRow('A', 'Tech', ok, [NOW - 15 * D], NOW).status, 'quiet');
  assert.equal(healthRow('A', 'Tech', ok, [NOW - 13 * D], NOW).status, 'reading');
});

test('posts in 7 days and the newest post; bad dates and far-future dates are ignored', () => {
  const r = healthRow('A', 'News', { ok: true, checkedAt: null }, [h(1), h(30), NOW - 8 * D, NaN, NOW + 30 * D], NOW);
  assert.equal(r.posts7, 2);
  assert.equal(r.lastPost, h(1));
});

test('the error shows only on a failing source, and Invention is marked unconfirmed', () => {
  assert.equal(healthRow('A', 'Tech', { ok: true, error: 'old', checkedAt: null }, [h(1)], NOW).error, undefined);
  assert.equal(healthRow('A', 'Invention', { ok: null, checkedAt: null }, [], NOW).unconfirmed, true);
  assert.equal(healthRow('A', 'Tech', { ok: null, checkedAt: null }, [], NOW).unconfirmed, false);
});

test('sorted failing first, then counted', () => {
  const rows = [
    healthRow('Z', 'Tech', { ok: true, checkedAt: null }, [h(1)], NOW),
    healthRow('B', 'Invention', { ok: false, error: 'e', checkedAt: null }, [], NOW),
    healthRow('A', 'Tech', { ok: false, error: 'e', checkedAt: null }, [], NOW),
    healthRow('M', 'Tech', { ok: true, checkedAt: null }, [], NOW),
  ];
  assert.deepEqual(sortRows(rows).map((r) => r.name), ['A', 'B', 'M', 'Z']);
  assert.deepEqual(counts(rows), { failing: 2, waiting: 0, quiet: 1, reading: 1, total: 4, unconfirmed: 1 });
});

test('ago', () => {
  assert.equal(ago(null, NOW), 'Never');
  assert.equal(ago(NOW - 5_000, NOW), 'Just now');
  assert.equal(ago(NOW - 180_000, NOW), '3 min ago');
  assert.equal(ago(h(5), NOW), '5 h ago');
  assert.equal(ago(NOW - D, NOW), '1 day ago');
  assert.equal(ago(NOW - 3 * D, NOW), '3 days ago');
});
