import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DAY, RESEARCH_TRENDING, trendingPhrases, type TrendItem } from './trending.ts';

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

// Posts that say nothing trending, so each blog counts as active in the week they are dated.
const quiet = (sources: string[], daysAgo: number) => sources.map((s) => post(s, 'Weekly notes', daysAgo));

test('a phrase used by three blogs this week trends, with its posts and blog count', () => {
  const items = [
    post('Alpha', 'Running Valkey in production', 1),
    post('Beta', 'Why we moved to Valkey', 2),
    post('Gamma', 'Valkey benchmarks', 3),
    ...quiet(['Alpha', 'Beta', 'Gamma'], 9),
  ];
  const [valkey] = trendingPhrases(items, NOW);
  assert.equal(valkey!.phrase, 'Valkey');
  assert.equal(valkey!.sources, 3);
  assert.equal(valkey!.links.length, 3);
});

test('nothing trends without an earlier week to compare with', () => {
  const items = ['A', 'B', 'C'].map((s) => post(s, 'Valkey arrives', 1));
  assert.deepEqual(phrases(items), []);
});

test('blogs are counted once however many posts they write', () => {
  const items = [post('Alpha', 'Valkey one', 1), post('Alpha', 'Valkey two', 2), post('Alpha', 'Valkey three', 3), post('Beta', 'Weekly notes', 1), ...quiet(['Alpha', 'Beta'], 9)];
  assert.deepEqual(phrases(items), []);
});

test('a blog does not make its own name trend', () => {
  const items = [...['Stripe', 'Stripe', 'Stripe'].map((s, i) => post(s, `Stripe ships thing ${i}`, 1)), ...quiet(['Stripe'], 9)];
  assert.deepEqual(phrases(items), []);
});

test('a topic that was as common the week before does not trend', () => {
  const items = [
    ...['Alpha', 'Beta', 'Gamma'].map((s) => post(s, 'Notes on Valkey', 1)),
    ...['Alpha', 'Beta', 'Gamma'].map((s) => post(s, 'Notes on Valkey again', 9)),
  ];
  assert.deepEqual(phrases(items), []);
});

test('a topic that was common two or three weeks ago is not new', () => {
  const blogs = ['A', 'B', 'C', 'D', 'E', 'F'];
  const items = [1, 16, 23].flatMap((days) => [...blogs.slice(0, 3).map((s) => post(s, 'Notes on Valkey', days)), ...quiet(blogs.slice(3), days)]);
  assert.deepEqual(phrases(items), []);
});

test('going from two blogs to three is a wobble, not a trend', () => {
  const blogs = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'];
  const items = [
    ...blogs.slice(0, 3).map((s) => post(s, 'Notes on Valkey', 1)),
    ...quiet(blogs.slice(3), 1),
    ...blogs.slice(0, 2).map((s) => post(s, 'Notes on Valkey', 9)),
    ...quiet(blogs.slice(2), 9),
  ];
  assert.deepEqual(phrases(items), []);
});

test('fewer blogs posting in the earlier week does not make a steady share look like a rise', () => {
  const blogs = ['A', 'B', 'C', 'D', 'E', 'F'];
  // Valkey is in half of the active blogs both weeks; only the number of blogs posting changed.
  const items = [
    ...blogs.slice(0, 3).map((s) => post(s, 'Notes on Valkey', 1)),
    ...quiet(blogs.slice(3), 1),
    post('A', 'Notes on Valkey', 9),
    post('B', 'Weekly notes', 9),
  ];
  assert.deepEqual(phrases(items), []);
});

test('a clear rise from one blog to seven beats a steady topic', () => {
  const blogs = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
  const items = [
    ...blogs.slice(0, 7).map((s) => post(s, 'Valkey arrives', 1)),
    post('A', 'Valkey before', 9),
    ...blogs.map((s) => post(s, 'Vectors everywhere', 2)),
    ...blogs.map((s) => post(s, 'Vectors everywhere', 10)),
  ];
  const found = phrases(items);
  assert.ok(found.length >= 1 && found.every((p) => p !== 'vectors' && p !== 'vectors everywhere'));
  assert.ok(found.some((p) => p === 'valkey' || p === 'arrives' || p === 'valkey arrives'));
});

test('posts older than four weeks are ignored', () => {
  const items = ['A', 'B', 'C'].map((s) => post(s, 'Valkey arrives', 40));
  assert.deepEqual(phrases(items), []);
});

test('phrases do not start or end with filler words and do not cross punctuation', () => {
  const items = [...['A', 'B', 'C'].map((s) => post(s, 'How we built Rust async runtime', 1, 'The end. Of the story')), ...quiet(['A', 'B', 'C'], 9)];
  const found = phrases(items);
  assert.ok(found.includes('rust async runtime') || found.includes('rust async') || found.includes('rust'));
  assert.ok(!found.some((p) => /^(how|we|built|the|of)\b/.test(p) || /\b(the|of|we)$/.test(p)));
  assert.ok(!found.includes('end of'));
});

test('spellings of one thing count together', () => {
  const items = [post('A', 'Model Context Protocol servers', 1), post('B', 'MCP in practice', 1), post('C', 'Why MCP matters', 2), ...quiet(['A', 'B', 'C'], 9)];
  assert.equal(trendingPhrases(items, NOW)[0]!.sources, 3);
});

test('phrases from the same posts are listed once', () => {
  const items = [...['A', 'B', 'C'].map((s) => post(s, 'Zig compiler internals', 1)), ...quiet(['A', 'B', 'C'], 9)];
  const found = phrases(items);
  assert.equal(found.length, 1);
});

test('bad dates and repeated links are skipped', () => {
  const dup = post('A', 'Valkey', 1);
  assert.deepEqual(phrases([{ ...dup, date: 'nonsense' }, dup, dup, post('B', 'Valkey', 1), ...quiet(['A', 'B'], 9)]), []);
});

test('a rise of less than three times is not news', () => {
  const blogs = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L'];
  const items = [
    ...blogs.slice(0, 8).map((s) => post(s, 'Notes on Valkey', 1)),
    ...quiet(blogs.slice(8), 1),
    ...blogs.slice(0, 5).flatMap((s) => [post(s, 'Notes on Valkey', 9), post(s, 'Notes on Valkey', 16), post(s, 'Notes on Valkey', 23)]),
    ...quiet(blogs.slice(5), 9),
    ...quiet(blogs.slice(5), 16),
    ...quiet(blogs.slice(5), 23),
  ];
  assert.deepEqual(phrases(items), []);
});

test('phrases that appear in the same posts are one trend that lists all their blogs and posts', () => {
  const items = [
    post('A', 'Valkey and Dragonfly compared', 1),
    post('B', 'Valkey versus Dragonfly', 1),
    post('C', 'Moving from Redis to Valkey and Dragonfly', 2),
    post('D', 'Dragonfly benchmarks', 2),
    ...quiet(['A', 'B', 'C', 'D'], 9),
  ];
  const found = trendingPhrases(items, NOW);
  assert.equal(found.length, 1);
  assert.equal(found[0]!.sources, 4);
  assert.equal(found[0]!.links.length, 4);
});

test('only titles are counted, not summaries', () => {
  const items = [
    ...['A', 'B', 'C'].map((s) => post(s, 'Weekly notes', 1, 'We moved to Valkey this week.')),
    ...quiet(['A', 'B', 'C'], 9),
  ];
  assert.deepEqual(trendingPhrases(items, NOW), []);
});

test('at most five trends are shown', () => {
  const topics = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf'];
  const blogs = ['A', 'B', 'C'];
  const items = [...topics.flatMap((t) => blogs.map((s) => post(s, `${t} arrives`, 1))), ...quiet(blogs, 9)];
  assert.equal(trendingPhrases(items, NOW).length, 5);
});

test('two blogs trend when the jump is big, even with one mention before', () => {
  const blogs = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'];
  const items = [
    post('A', 'Our response to the eMudhra incident', 1),
    post('B', 'Tracking eMudhra weak keys', 2),
    ...quiet(blogs.slice(2), 1),
    post('C', 'PHP2Shell and eMudhra patched', 9),
    ...[9, 16, 23].flatMap((days) => quiet(blogs, days)),
  ];
  const [top] = trendingPhrases(items, NOW);
  assert.equal(top!.phrase.toLowerCase(), 'emudhra');
  assert.equal(top!.sources, 2);
});

test('two blogs do not trend when it was just as common before', () => {
  const blogs = ['A', 'B', 'C', 'D', 'E', 'F'];
  const items = [
    ...blogs.slice(0, 2).map((s) => post(s, 'Notes on Valkey', 1)),
    ...quiet(blogs.slice(2), 1),
    ...[9, 16, 23].flatMap((days) => [...blogs.slice(0, 2).map((s) => post(s, 'Notes on Valkey', days)), ...quiet(blogs.slice(2), days)]),
  ];
  assert.deepEqual(phrases(items), []);
});

test('a phrase that is common every week does not trend however many blogs use it', () => {
  const blogs = ['A', 'B', 'C', 'D', 'E', 'F'];
  const items = [1, 9, 16, 23].flatMap((days) => blogs.map((s) => post(s, 'Agentic AI notes', days)));
  assert.deepEqual(phrases(items), []);
});

// Research: one feed holds many papers, so papers are counted, not blogs.
const paper = (feed: string, title: string, daysAgo: number) => post(feed, title, daysAgo);
const oldPapers = (n: number, daysAgo: number) => Array.from({ length: n }, (_, i) => paper('arXiv cs.AI', `Unrelated study number ${i} at ${daysAgo}`, daysAgo));
const research = (items: TrendItem[]) => trendingPhrases(items, NOW, RESEARCH_TRENDING).map((t) => t.phrase.toLowerCase());

test('research counts papers from one feed, and a cross-listed paper once', () => {
  const five = Array.from({ length: 5 }, (_, i) => paper('arXiv cs.AI', `Mamba variant ${i}`, 1));
  assert.ok(research([...five, ...oldPapers(10, 9)]).includes('mamba'));
  const four = five.slice(0, 4);
  const crossListed = four.map((p) => ({ ...p, source: 'arXiv cs.LG', link: p.link + '/lg' }));
  assert.deepEqual(research([...four, ...crossListed, ...oldPapers(10, 9)]), []);
});

test('research needs a 3x jump over earlier weeks', () => {
  const now = Array.from({ length: 6 }, (_, i) => paper('arXiv cs.AI', `Diffusion trick ${i}`, 1));
  const before = Array.from({ length: 6 }, (_, i) => paper('arXiv cs.AI', `Diffusion trick ${i}`, 9));
  assert.deepEqual(research([...now, ...before]), []);
});

test('research ignores words that open every paper title', () => {
  const items = [...Array.from({ length: 6 }, (_, i) => paper('JMLR', `Learning in world ${i} web report`, 1)), ...oldPapers(10, 9)];
  const found = research(items);
  assert.ok(!found.some((p) => ['learning', 'world', 'web', 'report'].includes(p)));
});

test('research shows at most three chips', () => {
  const topics = ['Mamba', 'Qwerty', 'Zorblax', 'Quixotic', 'Nebulon'];
  const items = [...topics.flatMap((t) => Array.from({ length: 5 }, (_, i) => paper('arXiv cs.AI', `${t} paper ${t}${i}`, 1))), ...oldPapers(30, 9)];
  assert.equal(trendingPhrases(items, NOW, RESEARCH_TRENDING).length, 3);
});

test('default options still count blogs, not posts', () => {
  const items = [...Array.from({ length: 6 }, (_, i) => post('Alpha', `Valkey ${i}`, 1)), ...quiet(['Alpha'], 9)];
  assert.deepEqual(phrases(items), []);
});

test('a trend says how many blogs used the phrase in the weeks before', () => {
  const blogs = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'];
  const items = [
    post('A', 'Our response to the eMudhra incident', 1),
    post('B', 'Tracking eMudhra weak keys', 2),
    ...quiet(blogs.slice(2), 1),
    post('C', 'PHP2Shell and eMudhra patched', 9),
    ...[9, 16, 23].flatMap((days) => quiet(blogs, days)),
  ];
  assert.equal(trendingPhrases(items, NOW)[0]!.before, 1);
});
