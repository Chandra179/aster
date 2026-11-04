import assert from 'node:assert/strict';
import test from 'node:test';
import { briefingPosts } from './briefing.ts';

const post = (source: string, n: number, day: string) => ({ source, title: ` ${source} ${n} `, link: `https://x.example/${source}/${n}`, date: `${day}T10:00:00Z`, summary: 's'.repeat(500) });
const START = Date.parse('2026-10-26T00:00:00Z');
const END = Date.parse('2026-11-02T00:00:00Z');

test('only research posts inside the week are used, numbered newest first, with the description cut', () => {
  const items = [post('A', 1, '2026-10-27'), post('A', 2, '2026-10-30'), post('B', 1, '2026-10-28'), post('Blog', 1, '2026-10-28'), post('A', 3, '2026-11-02'), post('A', 4, '2026-10-25')];
  const out = briefingPosts(items, new Set(['A', 'B']), START, END);
  assert.deepEqual(out.map((p) => [p.n, p.source, p.title]), [[1, 'A', 'A 2'], [2, 'B', 'B 1'], [3, 'A', 'A 1']]);
  assert.equal(out[0]!.summary.length, 240);
});

test('a busy source does not fill the cap alone, and a link counts once', () => {
  const items = [
    ...Array.from({ length: 10 }, (_, i) => post('Busy', i, '2026-10-30')),
    post('Quiet', 1, '2026-10-29'),
    post('Quiet', 2, '2026-10-28'),
    { ...post('Quiet', 1, '2026-10-29') },
  ];
  const out = briefingPosts(items, new Set(['Busy', 'Quiet']), START, END, 6);
  assert.equal(out.length, 6);
  assert.equal(out.filter((p) => p.source === 'Quiet').length, 2, 'both Quiet posts, once each');
  assert.equal(new Set(out.map((p) => p.link)).size, 6);
});

test('nothing in the week gives no posts', () => {
  assert.deepEqual(briefingPosts([], new Set(['A']), START, END), []);
  assert.deepEqual(briefingPosts([post('A', 1, '2026-12-01')], new Set(['A']), START, END), []);
});
