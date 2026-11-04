import test from 'node:test';
import assert from 'node:assert/strict';
import { followedBlogs, isWordKey, setBlogFollowed, wordFinder, mutedWords, normalizeWord, setWordMuted, wordKey, wordMatcher } from './muted-words.ts';

const post = (title: string, summary = '') => ({ title, summary });

test('a typed word is trimmed, lower-cased and tidied; empty or long ones are refused', () => {
  assert.equal(normalizeWord('  Crypto  '), 'crypto');
  assert.equal(normalizeWord('Machine   Learning'), 'machine learning');
  assert.equal(normalizeWord('   '), null);
  assert.equal(normalizeWord('x'.repeat(41)), null);
});

test('words are added to and removed from a muted set next to blogs, leaving the input alone', () => {
  const start = new Set(['Stripe']);
  const added = setWordMuted(start, ' Crypto ', true)!;
  assert.deepEqual([...added], ['Stripe', wordKey('crypto')]);
  assert.equal(start.size, 1);
  assert.deepEqual(mutedWords(added), ['crypto']);
  assert.deepEqual([...setWordMuted(added, 'CRYPTO', false)!], ['Stripe']);
  assert.equal(setWordMuted(start, '  ', true), null);
});

test('a word matches whole words only, in the title or the summary, in any case', () => {
  const match = wordMatcher(['go', 'crypto']);
  assert.equal(match(post('Why we moved to Go')), true);
  assert.equal(match(post('Google ships a thing')), false);
  assert.equal(match(post('Nothing', 'a note on CRYPTO markets')), true);
  assert.equal(match(post('Cryptography basics')), false);
  assert.equal(match(post('Mongo and django')), false);
});

test('words with symbols and phrases match, and nothing is muted without words', () => {
  assert.equal(wordMatcher(['c++'])(post('Modern C++ in 2026')), true);
  assert.equal(wordMatcher(['node.js'])(post('Node.js 24 released')), true);
  assert.equal(wordMatcher(['node.js'])(post('Nodexjs')), false);
  assert.equal(wordMatcher(['machine learning'])(post('Applied machine\n learning')), true);
  assert.equal(wordMatcher(['(a|b)'])(post('a')), false);
  assert.equal(wordMatcher([])(post('anything')), false);
});

test('followed words are kept apart from muted ones in the same set', () => {
  let set: ReadonlySet<string> = new Set();
  set = setWordMuted(set, 'Postgres', true, 'follow')!;
  set = setWordMuted(set, 'crypto', true)!;
  assert.deepEqual([...set], ['follow:postgres', 'word:crypto']);
  assert.deepEqual(mutedWords(set, 'follow'), ['postgres']);
  assert.deepEqual(mutedWords(set), ['crypto']);
  assert.deepEqual([...setWordMuted(set, 'postgres', false, 'follow')!], ['word:crypto']);
});

test('the finder says which followed word a post holds', () => {
  const find = wordFinder(['postgres', 'machine learning']);
  assert.equal(find(post('Tuning Postgres')), 'postgres');
  assert.equal(find(post('x', 'on machine  learning')), 'machine learning');
  assert.equal(find(post('Postgresql tips')), null);
  assert.equal(wordFinder([])(post('anything')), null);
});

test('a followed blog is kept in the same set, apart from words and from muted blogs', () => {
  let set: ReadonlySet<string> = new Set(['OpenAI', 'follow:rust']);
  set = setBlogFollowed(set, 'Netflix', true);
  assert.deepEqual(followedBlogs(set), ['Netflix']);
  assert.deepEqual(mutedWords(set, 'follow'), ['rust']);
  assert.equal(isWordKey('fblog:Netflix'), true);
  assert.equal(isWordKey('OpenAI'), false);
  assert.deepEqual([...setBlogFollowed(set, 'Netflix', false)], ['OpenAI', 'follow:rust']);
  assert.equal(set.has('fblog:Netflix'), true, 'the input is left alone');
});
