import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DAY, isFresh, LAUNCH, trendingPhrases, type TrendItem } from './trending.ts';

const NOW = Date.UTC(2026, 10, 7, 12);
let n = 0;
const post = (source: string, title: string, daysAgo: number, summary = ''): TrendItem => ({
  source,
  title,
  summary,
  link: `https://${source.toLowerCase().replaceAll(' ', '')}.example/${n++}`,
  date: new Date(NOW - daysAgo * DAY).toISOString(),
});
const phrases = (items: TrendItem[]) => trendingPhrases(items, NOW).map((t) => t.phrase.toLowerCase());

test('a phrase used by three blogs this week trends, with its posts and blog count', () => {
  const items = [
    post('Alpha', 'Running Valkey in production', 1),
    post('Beta', 'Why we moved to Valkey', 2),
    post('Gamma', 'Valkey benchmarks', 3),
  ];
  const [valkey] = trendingPhrases(items, NOW);
  assert.equal(valkey!.phrase, 'Valkey');
  assert.equal(valkey!.sources, 3);
  assert.equal(valkey!.links.length, 3);
});

test('blogs are counted once however many posts they write', () => {
  const items = [post('Alpha', 'Valkey one', 1), post('Alpha', 'Valkey two', 2), post('Alpha', 'Valkey three', 3), post('Beta', 'Valkey four', 1)];
  assert.deepEqual(phrases(items), []);
});

test('a blog does not make its own name trend', () => {
  const items = ['Stripe', 'Stripe', 'Stripe'].map((s, i) => post(s, `Stripe ships thing ${i}`, 1));
  assert.deepEqual(phrases(items), []);
});

test('a topic that was as common the week before does not trend', () => {
  const items = [
    ...['Alpha', 'Beta', 'Gamma'].map((s) => post(s, 'Notes on Valkey', 1)),
    ...['Alpha', 'Beta', 'Gamma'].map((s) => post(s, 'Notes on Valkey again', 9)),
  ];
  assert.deepEqual(phrases(items), []);
});

test('a rise from one blog to four beats a steady topic', () => {
  const items = [
    ...['A', 'B', 'C', 'D'].map((s) => post(s, 'Valkey arrives', 1)),
    post('A', 'Valkey before', 9),
    ...['A', 'B', 'C', 'D', 'E'].map((s) => post(s, 'Vectors everywhere', 2)),
    ...['A', 'B', 'C', 'D', 'E'].map((s) => post(s, 'Vectors everywhere', 10)),
  ];
  const found = phrases(items);
  assert.ok(found.length >= 1 && found.every((p) => p !== 'vectors' && p !== 'vectors everywhere'));
  assert.ok(found.some((p) => p === 'valkey' || p === 'arrives' || p === 'valkey arrives'));
});

test('posts older than two weeks are ignored', () => {
  const items = ['A', 'B', 'C'].map((s) => post(s, 'Valkey arrives', 20));
  assert.deepEqual(phrases(items), []);
});

test('phrases do not start or end with filler words and do not cross punctuation', () => {
  const items = ['A', 'B', 'C'].map((s) => post(s, 'How we built Rust async runtime', 1, 'The end. Of the story'));
  const found = phrases(items);
  assert.ok(found.includes('rust async runtime') || found.includes('rust async') || found.includes('rust'));
  assert.ok(!found.some((p) => /^(how|we|built|the|of)\b/.test(p) || /\b(the|of|we)$/.test(p)));
  assert.ok(!found.includes('end of'));
});

test('spellings of one thing count together', () => {
  const items = [post('A', 'Model Context Protocol servers', 1), post('B', 'MCP in practice', 1), post('C', 'Why MCP matters', 2)];
  assert.equal(trendingPhrases(items, NOW)[0]!.sources, 3);
});

test('phrases from the same posts are listed once', () => {
  const items = ['A', 'B', 'C'].map((s) => post(s, 'Zig compiler internals', 1));
  const found = phrases(items);
  assert.equal(found.length, 1);
});

test('bad dates and repeated links are skipped', () => {
  const dup = post('A', 'Valkey', 1);
  assert.deepEqual(phrases([{ ...dup, date: 'nonsense' }, dup, dup, post('B', 'Valkey', 1)]), []);
});

test('the New badge shows for five days after the launch and then goes', () => {
  assert.equal(isFresh(LAUNCH + 4 * DAY), true);
  assert.equal(isFresh(LAUNCH + 5 * DAY), false);
  assert.equal(isFresh(LAUNCH + 6 * DAY), false);
});
