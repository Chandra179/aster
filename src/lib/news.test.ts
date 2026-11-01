import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import blogSources from '../data/sources.json' with { type: 'json' };
import newsSources from '../data/news-sources.json' with { type: 'json' };
import envSources from '../data/environment-sources.json' with { type: 'json' };
import inventionSources from '../data/invention-sources.json' with { type: 'json' };
import { ago, ENV_REGIONS, inSection, laneOf, NEWS_SECTIONS, newsTrends, storyCards, type NewsItem } from './news.ts';
import { decodeVector, encodeVector } from './stories.ts';

const NOW = Date.UTC(2026, 9, 31, 12);
const HOUR = 60 * 60 * 1000;
const post = (source: string, title: string, hoursAgo: number, section = 'World'): NewsItem => ({
  source,
  title,
  link: `https://${source.replaceAll(' ', '').toLowerCase()}.example/${encodeURIComponent(title)}`,
  date: new Date(NOW - hoursAgo * HOUR).toISOString(),
  summary: '',
  section,
});

test('a story card names its outlets, newest post first, and says when it started and last moved', () => {
  const a = post('BBC News', 'Binance hacked', 6);
  const b = post('CNBC', 'Binance loses $6.3bn', 2, 'Business');
  const c = post('BBC News', 'What we know about the Binance hack', 1);
  const byLink = new Map([a, b, c].map((p) => [p.link, p]));
  const [card] = storyCards([{ phrase: 'Binance hacked', sources: 2, links: [c.link, b.link, a.link] }], byLink);
  assert.deepEqual(card!.outlets, ['BBC News', 'CNBC']);
  assert.equal(card!.firstAt, NOW - 6 * HOUR);
  assert.equal(card!.latestAt, NOW - 1 * HOUR);
  assert.equal(card!.section, 'World');
  assert.equal(card!.headline, 'Binance hacked');
});

test('two stories with the same headline get different ids, and the first keeps the headline as its id', () => {
  const posts = ['a', 'b', 'c', 'd', 'e'].map((x, i) => post(i % 2 ? 'CNBC' : 'BBC News', `Story ${x}`, i + 1));
  const byLink = new Map(posts.map((p) => [p.link, p]));
  const trend = (phrase: string, ...from: number[]) => ({ phrase, sources: 2, links: from.map((i) => posts[i]!.link) });
  const cards = storyCards([trend('Markets fall', 0, 1), trend('Vote count', 2, 3), trend('Markets fall', 4), trend('Markets fall', 0)], byLink);
  assert.deepEqual(cards.map((c) => c.headline), ['Markets fall', 'Vote count', 'Markets fall', 'Markets fall']);
  assert.deepEqual(cards.map((c) => c.id), ['Markets fall', 'Vote count', 'Markets fall (2)', 'Markets fall (3)']);
  assert.equal(new Set(cards.map((c) => c.id)).size, cards.length);
});

test('a story whose posts are no longer on the page has no card', () => {
  assert.deepEqual(storyCards([{ phrase: 'Gone', sources: 2, links: ['https://x.example/1'] }], new Map()), []);
});

test('time since a post reads in minutes, hours and days', () => {
  assert.equal(ago(NOW, NOW - 20 * 1000), '1m ago');
  assert.equal(ago(NOW, NOW - 40 * 60 * 1000), '40m ago');
  assert.equal(ago(NOW, NOW - 3 * HOUR), '3h ago');
  assert.equal(ago(NOW, NOW - 47 * HOUR), '47h ago');
  assert.equal(ago(NOW, NOW - 72 * HOUR), '3d ago');
  assert.equal(ago(NOW, NOW + HOUR), '1m ago');
});

test('a section chip keeps its posts, and no chip keeps all', () => {
  assert.equal(inSection({ section: 'World' }, 'World'), true);
  assert.equal(inSection({ section: 'World' }, 'Business'), false);
  assert.equal(inSection({ section: 'World' }, ''), true);
  // A post with several topics shows under each of them.
  assert.equal(inSection({ section: 'Climate and weather', categories: ['Climate and weather', 'Pollution and water'] }, 'Pollution and water'), true);
  assert.equal(inSection({ section: 'Climate and weather', categories: ['Climate and weather', 'Pollution and water'] }, 'Nature and land'), false);
});

test('news trends use the news settings: outlets, two days, a headline', () => {
  const vectors = new Map<string, Int8Array>();
  const direction = (seed: number) => {
    let s = seed >>> 0;
    return Array.from({ length: 48 }, () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32 - 0.5));
  };
  const common = direction(1);
  const add = (p: NewsItem, about: number | null, k: number) => {
    const t = direction(about ?? 1000 + k);
    const own = direction(5000 + k);
    vectors.set(p.link, decodeVector(encodeVector(common.map((c, i) => 6 * c + 1.6 * t[i]! + 0.6 * own[i]!))));
    return p;
  };
  const items = [
    add(post('BBC News', 'Poland court stand-off', 3), 7, 0),
    add(post('The Guardian', 'Riot police sent to Poland court', 5), 7, 1),
    ...Array.from({ length: 50 }, (_, i) => add(post(`Outlet ${i % 9}`, `Unrelated ${i}`, 1 + (i % 40)), null, 10 + i)),
  ];
  const [story] = newsTrends(items, vectors, NOW);
  assert.equal(story!.sources, 2);
  assert.ok(['Poland court stand-off', 'Riot police sent to Poland court'].includes(story!.phrase));
});

test('every news feed has a known section, a country and its icon file', () => {
  assert.ok(newsSources.length > 0);
  for (const f of newsSources) {
    assert.ok(NEWS_SECTIONS.includes(f.section), `${f.name}: unknown section ${f.section}`);
    assert.ok(f.country, `${f.name}: no country`);
    if ('icon' in f && f.icon) assert.ok(existsSync(new URL(`../../public${f.icon}`, import.meta.url)), `${f.name}: missing ${f.icon}`);
  }
  assert.equal(new Set(newsSources.map((f) => f.feedUrl)).size, newsSources.length, 'duplicate feed url');
});

// The page tells a news post from a blog post by the name of its source (a saved post keeps only that), so the two lists must
// never share a name.
test('no news outlet has the name of a blog source', () => {
  const blogs = new Set(blogSources.map((s) => s.name));
  const clash = [...new Set(newsSources.map((f) => f.outlet))].filter((outlet) => blogs.has(outlet));
  assert.deepEqual(clash, []);
});

// Environment feeds ride the news pipeline, so they follow the same rules, and a name or feed address used by two lists would
// make the page and the Worker mix the lanes up.
test('every environment feed has a known region and a country, and no name or address is shared with news or the blogs', () => {
  assert.ok(envSources.length > 0);
  for (const f of envSources) {
    assert.ok(ENV_REGIONS.includes(f.section), `${f.name}: unknown region ${f.section}`);
    assert.ok(f.country, `${f.name}: no country`);
    assert.ok(!('role' in f) || f.role === 'research' || f.role === 'outlet', `${f.name}: unknown role`);
  }
  const names = [...blogSources.map((s) => s.name), ...newsSources.flatMap((f) => [f.name, f.outlet]), ...envSources.flatMap((f) => [f.name, f.outlet])];
  const own = envSources.flatMap((f) => [f.name, f.outlet]);
  assert.deepEqual(own.filter((n) => names.filter((x) => x === n).length > own.filter((x) => x === n).length), []);
  const urls = [...newsSources, ...envSources].map((f) => f.feedUrl);
  assert.equal(new Set(urls).size, urls.length, 'duplicate feed url');
});

test('broad Environment feeds only show posts that match a topic, and an aggregator is not counted as an outlet', () => {
  const by = (name: string) => envSources.find((f) => f.name === name) as { topicalOnly?: boolean; role?: string };
  assert.equal(by('BBC Science & Environment').topicalOnly, true);
  assert.equal(by('Guardian Environment').topicalOnly, true);
  assert.equal(by('Mongabay').topicalOnly, undefined);
  assert.equal(by('The Daily Climate').role, 'research');
});

test('every invention feed has a country, and no name or address is shared with another list', () => {
  assert.ok(inventionSources.length > 0);
  for (const f of inventionSources) assert.ok(f.country, `${f.name}: no country`);
  const own = inventionSources.flatMap((f) => [f.name, f.outlet]);
  const others = [...blogSources.map((s) => s.name), ...newsSources.flatMap((f) => [f.name, f.outlet]), ...envSources.flatMap((f) => [f.name, f.outlet])];
  assert.deepEqual(own.filter((n) => others.includes(n)), []);
  const urls = [...newsSources, ...envSources, ...inventionSources, ...blogSources].map((f) => f.feedUrl);
  assert.equal(new Set(urls).size, urls.length, 'duplicate feed url');
});

test('a post with no lane is news', () => {
  assert.equal(laneOf({ lane: 'invention' }), 'invention');
  assert.equal(laneOf({}), 'news');
  assert.equal(laneOf({ lane: 'environment' }), 'environment');
  assert.equal(laneOf({ lane: 'other' }), 'news');
});
