import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildIndex, highlight, MAX_QUERY_TERMS, queryTerms, searchLinks } from './search.ts';

const posts = [
  { link: 'a', source: 'Cloudflare', title: 'Scaling Postgres connections', summary: 'A pooler keeps latency flat.', topics: ['Data'] },
  { link: 'b', source: 'Stripe', title: 'Designing idempotent APIs', summary: 'Retries are safe, including a Postgres table for request keys.', topics: ['Infrastructure'] },
  { link: 'c', source: 'Netflix', title: 'Streaming Kafka events at scale', summary: 'Partitioning and consumer lag.', topics: ['Data'] },
  { link: 'd', source: 'Discord', title: 'Why we moved a hot path to Rust', summary: 'Garbage collection spikes.', topics: ['Languages'] },
  { link: 'e', source: 'Uber', title: 'Kubernetes at scale', summary: 'Operating many clusters.', topics: ['Infrastructure'] },
];
const index = buildIndex(posts, (p) => p.topics);
const links = (q: string) => searchLinks(index, q).links;

test('a word matches the start of a word, in any letter case', () => {
  assert.deepEqual(links('postg'), ['a', 'b']);
  assert.deepEqual(links('KAFKA'), ['c']);
  assert.deepEqual(links('gres'), [], 'the middle of a word does not match');
});

test('every typed word must match', () => {
  assert.deepEqual(links('postgres table'), ['b']);
  assert.deepEqual(links('postgres rust'), []);
});

test('a title match ranks above a summary match', () => {
  assert.deepEqual(links('postgres'), ['a', 'b']);
});

test('source and topic names are searched too', () => {
  assert.deepEqual(links('stripe'), ['b']);
  assert.deepEqual(links('languages'), ['d']);
});

test('an empty or symbol-only query matches nothing and is not an error', () => {
  assert.deepEqual(links(''), []);
  assert.deepEqual(links('  '), []);
  assert.deepEqual(links('+++'), []);
});

test('regex characters in the query are harmless', () => {
  assert.deepEqual(links('(post'), ['a', 'b']);
  assert.deepEqual(links('.*'), []);
  assert.deepEqual(highlight('Postgres (v2)', '(.*'), [{ text: 'Postgres (v2)', hit: false }]);
});

test('a typo finds the post only when nothing matches exactly', () => {
  const typo = searchLinks(index, 'kubernates');
  assert.deepEqual(typo, { links: ['e'], fuzzy: true });
  assert.deepEqual(searchLinks(index, 'kubernetes'), { links: ['e'], fuzzy: false });
});

test('words under 5 letters are never fuzzed', () => {
  assert.deepEqual(links('rest'), []);
  assert.deepEqual(links('kafk'), ['c'], 'a half-typed word still matches by prefix');
});

test('a query that matches exactly returns the same posts with or without the typo retry', () => {
  for (const q of ['postgres', 'scale', 'data', 'garbage collection']) {
    assert.equal(searchLinks(index, q).fuzzy, false, q);
  }
});

test('queryTerms splits on anything that is not a letter or digit', () => {
  assert.deepEqual(queryTerms('  C++ / Go-lang 2 '), ['c', 'go', 'lang', '2']);
});

test('highlight marks the start of each matching word and keeps the rest of the text', () => {
  const segs = highlight('Scaling Postgres connections', 'postg conn');
  assert.deepEqual(segs, [
    { text: 'Scaling ', hit: false },
    { text: 'Postg', hit: true },
    { text: 'res ', hit: false },
    { text: 'conn', hit: true },
    { text: 'ections', hit: false },
  ]);
  assert.equal(segs.map((s) => s.text).join(''), 'Scaling Postgres connections');
});

test('highlight returns the text unchanged when nothing matches', () => {
  assert.deepEqual(highlight('Hello world', 'zzz'), [{ text: 'Hello world', hit: false }]);
  assert.deepEqual(highlight('Hello world', ''), [{ text: 'Hello world', hit: false }]);
});

test('duplicate links are indexed once', () => {
  const dup = buildIndex([posts[0], posts[0]], (p) => p.topics);
  assert.deepEqual(searchLinks(dup, 'postgres').links, ['a']);
});

test('only the first words of a very long query are used', () => {
  const filler = Array.from({ length: MAX_QUERY_TERMS }, () => 'postgres').join(' ');
  assert.deepEqual(links(`${filler} zzzzzz`), ['a', 'b'], 'words past the limit are ignored');
  assert.deepEqual(links(`zzzzzz ${filler}`), [], 'a word inside the limit still has to match');
});
