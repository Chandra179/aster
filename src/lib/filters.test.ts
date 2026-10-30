import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesTopics, toggleSource, visibleTopics } from './filters.ts';

const set = (...a: string[]) => new Set(a);
const SUB = 'AI and ML: ML Systems';

test('nothing chosen passes every post', () => {
  assert.equal(matchesTopics(['Data'], set()), true);
  assert.equal(matchesTopics([], set()), true);
});

test('a chosen topic passes its posts, including those with a sub-topic', () => {
  assert.equal(matchesTopics(['AI and ML', SUB], set('AI and ML')), true);
  assert.equal(matchesTopics(['Data'], set('AI and ML')), false);
  assert.equal(matchesTopics(['Data'], set('AI and ML', 'Data')), true);
});

test('choosing a sub-topic narrows its parent; a sub-topic without its parent does nothing', () => {
  assert.equal(matchesTopics(['AI and ML', SUB], set('AI and ML', SUB)), true);
  assert.equal(matchesTopics(['AI and ML'], set('AI and ML', SUB)), false);
  assert.equal(matchesTopics(['AI and ML', SUB], set(SUB)), false);
  assert.equal(matchesTopics(['Data'], set('AI and ML', SUB, 'Data')), true, 'another chosen topic is not narrowed');
});

test('only topics with enough posts get a chip, in the given order', () => {
  const counts = new Map([['Data', 12], ['Security', 40], ['Languages', 9]]);
  assert.deepEqual(visibleTopics(counts, ['Security', 'Data', 'Languages', 'Web and Mobile'], 10), ['Security', 'Data']);
});

test('tapping a source adds it, and tapping it again drops it', () => {
  const all = ['A', 'B', 'C'];
  assert.deepEqual([...toggleSource(set(), all, 'A')], ['A']);
  assert.deepEqual([...toggleSource(set('A'), all, 'B')], ['A', 'B']);
  assert.deepEqual([...toggleSource(set('A', 'B'), all, 'A')], ['B']);
});

test('dropping the last source, or choosing every source, goes back to no source filter', () => {
  const all = ['A', 'B', 'C'];
  assert.equal(toggleSource(set('A'), all, 'A').size, 0);
  assert.equal(toggleSource(set('A', 'B'), all, 'C').size, 0);
});

test('with every source unticked, a tap picks just that source', () => {
  assert.deepEqual([...toggleSource(set(), ['A', 'B', 'C'], 'B', true)], ['B']);
});

test('the input set is left alone', () => {
  const chosen = set('A');
  toggleSource(chosen, ['A', 'B', 'C'], 'B');
  assert.deepEqual([...chosen], ['A']);
});
