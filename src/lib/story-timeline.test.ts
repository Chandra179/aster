import assert from 'node:assert/strict';
import test from 'node:test';
import { afterLabel, buildTimeline, markChanges, spanLabel } from './story-timeline.ts';

const p = (outlet: string, title: string, date: string, link = `https://x.example/${outlet}/${date}`) => ({ outlet, title, date, link });

test('each outlet counts once, by its earliest post, oldest first', () => {
  const t = buildTimeline([
    p('B', 'Bank keeps rates unchanged', '2026-11-04T01:24:00Z'),
    p('A', 'Bank holds rates', '2026-11-04T01:00:00Z'),
    p('B', 'Later update from B', '2026-11-04T05:00:00Z'),
    p('C', 'Bad date', 'not a date'),
  ]);
  assert.deepEqual(t.events.map((e) => e.outlet), ['A', 'B']);
  assert.deepEqual(t.events.map((e) => e.after), [0, 24 * 60_000]);
  assert.equal(t.events[1]!.title, 'Bank keeps rates unchanged');
  assert.deepEqual(t.marks, [0, 1]);
});

test('empty and single-outlet timelines', () => {
  assert.deepEqual(buildTimeline([]), { events: [], marks: [], spanMs: 0 });
  const one = buildTimeline([p('A', 'Only report', '2026-11-04T01:00:00Z')]);
  assert.deepEqual(one.marks, [0]);
  assert.equal(one.spanMs, 0);
});

test('marks run from 0 to 1 by time', () => {
  const t = buildTimeline([p('A', 'x', '2026-11-04T00:00:00Z'), p('B', 'x', '2026-11-04T01:00:00Z'), p('C', 'x', '2026-11-04T04:00:00Z')]);
  assert.deepEqual(t.marks, [0, 0.25, 1]);
  assert.equal(t.spanMs, 4 * 3_600_000);
});

test('words that are not in the first headline are marked, short words and punctuation are not', () => {
  const parts = markChanges('Bank holds rates as inflation eases', 'Bank keeps rates unchanged as inflation eases');
  assert.deepEqual(parts.filter((x) => x.changed).map((x) => x.text), ['keeps', 'unchanged']);
  assert.equal(parts.map((x) => x.text).join(' '), 'Bank keeps rates unchanged as inflation eases');
  const punct = markChanges('Rates hold.', 'Rates, hold');
  assert.ok(punct.every((x) => !x.changed), 'case and punctuation do not count as a change');
});

test('a headline worded another way is not marked at all, and the first is never marked', () => {
  assert.ok(markChanges('Bank holds rates', 'Households brace another quarter').every((x) => !x.changed));
  const t = buildTimeline([p('A', 'Bank holds rates', '2026-11-04T00:00:00Z'), p('B', 'Rates on hold', '2026-11-04T01:00:00Z')]);
  assert.ok(t.events[0]!.parts.every((x) => !x.changed));
});

test('labels for the time since the first report', () => {
  assert.equal(afterLabel(0), 'at the same time');
  assert.equal(afterLabel(24 * 60_000), '+24 min');
  assert.equal(afterLabel(70 * 60_000), '+1 h 10 min');
  assert.equal(afterLabel(2 * 3_600_000), '+2 h');
  assert.equal(afterLabel(51 * 3_600_000), '+2 days 3 h');
  assert.equal(afterLabel(24 * 3_600_000), '+1 day');
  assert.equal(spanLabel(7 * 3_600_000), '7 h');
  assert.equal(spanLabel(0), 'no time');
});
