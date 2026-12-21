import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeVector, encodeVector, findStories, NEWS_STORIES, storyTrends } from './stories.ts';
import type { TrendItem } from './stories.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 9, 31, 12);
const DIM = 48;
const HOURS = 1 / 24;

// Small deterministic random numbers, so the tests do not change from run to run.
function random(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32 - 0.5;
  };
}
const direction = (seed: number) => {
  const r = random(seed);
  return Array.from({ length: DIM }, () => r());
};
// Every post shares a large common part, like real embeddings of one field (unrelated posts still score very high).
const COMMON = direction(1);
const topics = new Map<string, number[]>();
const topic = (name: string) => {
  if (!topics.has(name)) topics.set(name, direction(100 + topics.size));
  return topics.get(name)!;
};

let n = 0;
const vectors = new Map<string, Int8Array>();
// A post about `about` (or about nothing in particular), written by `source`, `daysAgo` days ago (`n * HOURS` for hours).
function post(source: string, title: string, about: string | null, daysAgo = 1 / 24): TrendItem {
  const link = `https://${source.replaceAll(' ', '').toLowerCase()}.example/${n++}`;
  const own = direction(10_000 + n);
  const t = about ? topic(about) : direction(20_000 + n);
  const vector = COMMON.map((c, i) => 6 * c + 1.6 * t[i]! + 0.6 * own[i]!);
  vectors.set(link, decodeVector(encodeVector(vector)));
  return { source, title, link, summary: '', date: new Date(NOW - daysAgo * DAY_MS).toISOString() };
}

test('vectors survive the trip through bytes', () => {
  const v = direction(5);
  const back = decodeVector(encodeVector(v));
  const norm = Math.sqrt(v.reduce((t, x) => t + x * x, 0));
  v.forEach((x, i) => assert.ok(Math.abs(back[i]! / 127 - x / norm) < 0.01));
});

// Unrelated posts from nine outlets over the last 40 hours: the background the pairs are compared with.
const outlets = (count: number) => Array.from({ length: count }, (_, i) => post(`Outlet ${i % 9}`, `Unrelated item ${i}`, null, (1 + (i % 40)) * HOURS));

test('one name in many unrelated posts is not a story', () => {
  const items = [
    post('BBC News', 'Binance shares fall', null),
    post('CNBC', 'Binance plans a new exchange', null),
    post('Sky News', 'Who runs Binance now', null),
    post('The Guardian', 'Binance in numbers', null),
    ...outlets(60),
  ];
  // (Two of the unrelated posts may pair up by chance; what matters is that the Binance ones do not.)
  const linked = storyTrends(items, vectors, NOW, NEWS_STORIES).flatMap((t) => t.links);
  assert.ok(!items.slice(0, 4).some((p) => linked.includes(p.link)));
});

test('the result does not depend on how high all the similarities are', () => {
  const items = [post('BBC News', 'Court ruling one', 'court', 3 * HOURS), post('CNBC', 'Court ruling two', 'court', 4 * HOURS), ...outlets(60)];
  const before = storyTrends(items, vectors, NOW, NEWS_STORIES).map((t) => t.phrase);
  assert.ok(before.some((p) => p.startsWith('Court ruling')));
  // Make every post closer to every other by adding more of the common part.
  const tightened = new Map([...vectors].map(([link, v]) => [link, decodeVector(encodeVector(Array.from(v, (x, i) => x + 40 * COMMON[i]!)))]));
  assert.deepEqual(storyTrends(items, tightened, NOW, NEWS_STORIES).map((t) => t.phrase), before);
});

test('two stories stay two stories', () => {
  const items = [
    post('BBC News', 'Court ruling one', 'court', 3 * HOURS),
    post('CNBC', 'Court ruling two', 'court', 4 * HOURS),
    post('Sky News', 'Tariff talks one', 'tariff', 3 * HOURS),
    post('The Guardian', 'Tariff talks two', 'tariff', 4 * HOURS),
    ...outlets(60),
  ];
  assert.equal(storyTrends(items, vectors, NOW, NEWS_STORIES).length, 2);
});

test('no more groups than the cap', () => {
  const items = [
    ...['a', 'b', 'c', 'd', 'e', 'f', 'g'].flatMap((t) => [post(`X${t}`, `${t} story one`, t, 3 * HOURS), post(`Y${t}`, `${t} story two`, t, 4 * HOURS)]),
    ...outlets(60),
  ];
  assert.equal(storyTrends(items, vectors, NOW, { ...NEWS_STORIES, maxGroups: 3 }).length, 3);
});

test('nothing to group gives nothing', () => {
  assert.deepEqual(storyTrends([], vectors, NOW, NEWS_STORIES), []);
  assert.deepEqual(storyTrends([post('A', 'Only one', 'x')], vectors, NOW, NEWS_STORIES), []);
});

test('news: two outlets within two days are a story, named by a real headline', () => {
  const items = [
    post('BBC News', 'Binance hit by record $6.3bn crypto hack', 'binance', 3 * HOURS),
    post('CNBC', '$6.3 billion Binance hack is largest crypto theft on record', 'binance', 5 * HOURS),
    ...outlets(60),
  ];
  const [story] = storyTrends(items, vectors, NOW, NEWS_STORIES);
  assert.equal(story!.sources, 2);
  assert.equal(story!.links.length, 2);
  // Not the shared word "Binance" (which would also name every other story about Binance).
  assert.ok(['Binance hit by record $6.3bn crypto hack', '$6.3 billion Binance hack is largest crypto theft on record'].includes(story!.phrase));
});

test('news: a story older than the window is left out, one older than a day and a half is not trending', () => {
  const old = [post('BBC News', 'Court ruling one', 'court', 60 * HOURS), post('CNBC', 'Court ruling two', 'court', 61 * HOURS), ...outlets(60)];
  assert.deepEqual(storyTrends(old, vectors, NOW, NEWS_STORIES), []);
  const stale = [post('BBC News', 'Tariff talks one', 'tariff', 40 * HOURS), post('CNBC', 'Tariff talks two', 'tariff', 41 * HOURS), ...outlets(60)];
  assert.deepEqual(storyTrends(stale, vectors, NOW, NEWS_STORIES), []);
});

test('news: a fresh story of two outlets ranks above an older one of three', () => {
  const items = [
    post('BBC News', 'Old story one', 'older', 30 * HOURS),
    post('CNBC', 'Old story two', 'older', 31 * HOURS),
    post('Sky News', 'Old story three', 'older', 32 * HOURS),
    post('The Guardian', 'Fresh story one', 'fresh', 1 * HOURS),
    post('Al Jazeera', 'Fresh story two', 'fresh', 2 * HOURS),
    ...outlets(60),
  ];
  const fresh = storyTrends(items, vectors, NOW, NEWS_STORIES);
  assert.deepEqual(fresh.map((t) => t.sources), [2, 3]);
});

test('news: outlets writing now count for more than outlets that wrote a day ago, and one fresh post does not revive an old story', () => {
  const items = [
    // Three outlets, two of them a day ago and one just now.
    post('BBC News', 'Old story one', 'older', 25 * HOURS),
    post('CNBC', 'Old story two', 'older', 26 * HOURS),
    post('Sky News', 'Old story three', 'older', 1 * HOURS),
    // Three outlets, all within the last two hours.
    post('The Guardian', 'Hot story one', 'hot', 1 * HOURS),
    post('Al Jazeera', 'Hot story two', 'hot', 1.5 * HOURS),
    post('France 24', 'Hot story three', 'hot', 2 * HOURS),
    ...outlets(60),
  ];
  const ranked = storyTrends(items, vectors, NOW, NEWS_STORIES);
  assert.equal(ranked.length, 2);
  assert.ok(ranked[0]!.phrase.startsWith('Hot story'));
});

test('news: a story covered from several countries ranks above one covered from a single country', () => {
  const country = (o: string) => (['BBC News', 'Sky News', 'The Guardian'].includes(o) ? 'United Kingdom' : o);
  const items = [
    post('BBC News', 'Home story one', 'home', 1 * HOURS),
    post('Sky News', 'Home story two', 'home', 1 * HOURS),
    post('The Guardian', 'Home story three', 'home', 1 * HOURS),
    post('CNBC', 'Abroad story one', 'abroad', 1 * HOURS),
    post('Al Jazeera', 'Abroad story two', 'abroad', 1 * HOURS),
    post('France 24', 'Abroad story three', 'abroad', 1 * HOURS),
    ...outlets(60),
  ];
  const plain = storyTrends(items, vectors, NOW, NEWS_STORIES);
  const withCountries = storyTrends(items, vectors, NOW, { ...NEWS_STORIES, countryOf: country });
  assert.ok(withCountries[0]!.phrase.startsWith('Abroad story'));
  assert.equal(plain.length, 2);
});

test('news: one outlet writing many posts about an event is not a story', () => {
  const items = [...Array.from({ length: 4 }, (_, i) => post('BBC News', `Live: election night update ${i}`, 'election', (i + 1) * HOURS)), ...outlets(60)];
  assert.deepEqual(storyTrends(items, vectors, NOW, NEWS_STORIES), []);
});

test('the similarity of two posts is symmetric and compares a post with itself as zero', () => {
  const items = [post('A', 'Valkey one', 'valkey'), post('B', 'Valkey two', 'valkey'), ...outlets(60)];
  const { zOf, stories } = findStories(items, vectors, NOW, NEWS_STORIES);
  assert.equal(zOf(0, 0), 0);
  assert.equal(zOf(0, 1), zOf(1, 0));
  assert.ok(zOf(0, 1) > zOf(0, 5));
  assert.equal(stories.length, 1);
});
