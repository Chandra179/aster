import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DAY } from './trending.ts';
import { decodeVector, encodeVector, findStories, NEWS_STORIES, RESEARCH_STORIES, storyTrends, type StoryOptions } from './stories.ts';
import type { TrendItem } from './trending.ts';

const NOW = Date.UTC(2026, 9, 31, 12);
const DIM = 48;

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
// A post about `about` (or about nothing in particular), written by `source`, `daysAgo` days ago.
function post(source: string, title: string, about: string | null, daysAgo = 1): TrendItem {
  const link = `https://${source.replaceAll(' ', '').toLowerCase()}.example/${n++}`;
  const own = direction(10_000 + n);
  const t = about ? topic(about) : direction(20_000 + n);
  const vector = COMMON.map((c, i) => 6 * c + 1.6 * t[i]! + 0.6 * own[i]!);
  vectors.set(link, decodeVector(encodeVector(vector)));
  return { source, title, link, summary: '', date: new Date(NOW - daysAgo * DAY).toISOString() };
}
const crowd = (count: number) => Array.from({ length: count }, (_, i) => post(`Blog ${i}`, `Notes number ${i}`, null, 1 + (i % 6)));
const names = (items: TrendItem[], options?: StoryOptions) => storyTrends(items, vectors, NOW, options).map((t) => t.phrase.toLowerCase());

test('vectors survive the trip through bytes', () => {
  const v = direction(5);
  const back = decodeVector(encodeVector(v));
  const norm = Math.sqrt(v.reduce((t, x) => t + x * x, 0));
  v.forEach((x, i) => assert.ok(Math.abs(back[i]! / 127 - x / norm) < 0.01));
});

test('posts about one thing from two blogs are a story, named by the words they share', () => {
  const items = [
    post('Cloudflare', 'Tracking exploitation of eMudhra weak keys', 'emudhra', 0),
    post('Go', 'Our response to the eMudhra key disclosure', 'emudhra', 5),
    ...crowd(40),
  ];
  const [story] = storyTrends(items, vectors, NOW);
  assert.equal(story!.phrase, 'eMudhra');
  assert.equal(story!.sources, 2);
  assert.equal(story!.links.length, 2);
});

test('one word in many unrelated posts is not a story', () => {
  const items = [
    post('NVIDIA', 'Agentic AI joins the search for signals', null),
    post('AWS Architecture', 'Agentic AI Well-Architected reviews', null),
    post('Docker', 'Win the agentic era together', null),
    post('OpenAI', 'Building the agentic operating system', null),
    ...crowd(40),
  ];
  assert.deepEqual(names(items), []);
});

test('one blog writing many posts about a topic is not a story', () => {
  const items = [...Array.from({ length: 4 }, (_, i) => post('Alpha', `Valkey part ${i}`, 'valkey')), ...crowd(40)];
  assert.deepEqual(names(items), []);
});

test('posts older than 7 days are left out', () => {
  const items = [post('A', 'Valkey one', 'valkey', 9), post('B', 'Valkey two', 'valkey', 10), ...crowd(40)];
  assert.deepEqual(names(items), []);
});

test('the result does not depend on how high all the similarities are', () => {
  const items = [post('A', 'Valkey one', 'valkey'), post('B', 'Valkey two', 'valkey'), ...crowd(40)];
  const before = names(items);
  assert.equal(before.length, 1);
  // Make every post closer to every other by adding more of the common part.
  const tightened = new Map([...vectors].map(([link, v]) => [link, decodeVector(encodeVector(Array.from(v, (x, i) => x + 40 * COMMON[i]!)))]));
  assert.deepEqual(storyTrends(items, tightened, NOW).map((t) => t.phrase.toLowerCase()), before);
});

test('two stories stay two stories', () => {
  const items = [
    post('A', 'Valkey on the edge', 'valkey'),
    post('B', 'Moving to Valkey', 'valkey'),
    post('C', 'Zig compiler caches', 'zig'),
    post('D', 'What the Zig compiler taught us', 'zig'),
    ...crowd(50),
  ];
  assert.deepEqual(names(items).sort(), ['valkey', 'zig compiler'].sort());
});

test('a story with no shared words is named after its most central post', () => {
  const items = [post('A', 'A short note about certificates and keys at scale today', 'certs'), post('B', 'Revoking trust anchors', 'certs'), ...crowd(40)];
  const [story] = storyTrends(items, vectors, NOW);
  assert.ok(story!.phrase.length > 0 && story!.phrase.split(' ').length <= 7);
});

test('research counts papers, joins a paper listed in two feeds, and needs five', () => {
  const lists = (count: number, withCopy: boolean) => {
    const papers = Array.from({ length: count }, (_, i) => post('arXiv cs.AI', `Mamba state space variant ${i}`, 'mamba'));
    const copies = withCopy ? papers.slice(0, 2).map((p) => ({ ...p, source: 'arXiv cs.LG', link: p.link + '/lg' })) : [];
    copies.forEach((c) => vectors.set(c.link, vectors.get(c.link.replace('/lg', ''))!));
    return [...papers, ...copies, ...Array.from({ length: 40 }, (_, i) => post('arXiv cs.AI', `Unrelated paper ${i} ${n}`, null))];
  };
  assert.deepEqual(names(lists(4, true), RESEARCH_STORIES), []);
  assert.equal(storyTrends(lists(5, true), vectors, NOW, RESEARCH_STORIES)[0]!.sources, 5);
});

test('no more groups than the cap', () => {
  const items = [
    ...['a', 'b', 'c', 'd', 'e', 'f', 'g'].flatMap((t) => [post(`X${t}`, `${t} story one`, t), post(`Y${t}`, `${t} story two`, t)]),
    ...crowd(40),
  ];
  assert.equal(storyTrends(items, vectors, NOW, { maxGroups: 3 }).length, 3);
});

test('nothing to group gives nothing', () => {
  assert.deepEqual(storyTrends([], vectors, NOW), []);
  assert.deepEqual(storyTrends([post('A', 'Only one', 'x')], vectors, NOW), []);
});

// News: outlets instead of blogs, hours instead of days.
const HOURS = 1 / 24;
const outlets = (count: number) => Array.from({ length: count }, (_, i) => post(`Outlet ${i % 9}`, `Unrelated item ${i}`, null, (1 + (i % 40)) * HOURS));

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
  // The same posts are a story when ranked by size alone.
  assert.equal(storyTrends(stale, vectors, NOW, { ...NEWS_STORIES, rank: 'size' }).length, 1);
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
  const bySize = storyTrends(items, vectors, NOW, { ...NEWS_STORIES, rank: 'size' });
  assert.deepEqual(bySize.map((t) => t.sources), [3, 2]);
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
  const items = [post('A', 'Valkey one', 'valkey'), post('B', 'Valkey two', 'valkey'), ...crowd(40)];
  const { zOf, stories } = findStories(items, vectors, NOW);
  assert.equal(zOf(0, 0), 0);
  assert.equal(zOf(0, 1), zOf(1, 0));
  assert.ok(zOf(0, 1) > zOf(0, 5));
  assert.equal(stories.length, 1);
});
