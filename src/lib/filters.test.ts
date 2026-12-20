import assert from 'node:assert/strict';
import test from 'node:test';
import { readSourceFilter, writeSourceFilter, knownSelection, matchesTopics, OTHER_TOPIC, topicsOrOther, toggleSource, topicChipPressed, visibleTopics } from './filters.ts';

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

test('the first chip (no topic) is pressed only when no topic is chosen and News is off', () => {
  assert.equal(topicChipPressed('', set(), false), true);
  assert.equal(topicChipPressed('', set('AI and ML'), false), false, 'a chosen topic takes the press from the first chip');
  assert.equal(topicChipPressed('', set(SUB), false), false);
  assert.equal(topicChipPressed('', set(), true), false, 'not in the News view');
});

test('a topic chip is pressed while its topic is chosen', () => {
  assert.equal(topicChipPressed('AI and ML', set('AI and ML'), false), true);
  assert.equal(topicChipPressed('Data', set('AI and ML'), false), false);
  assert.equal(topicChipPressed('Data', set(), false), false);
});

test('a post with no topic is Other, and Other filters to just those posts', () => {
  assert.deepEqual(topicsOrOther([]), [OTHER_TOPIC]);
  assert.deepEqual(topicsOrOther(['']), [OTHER_TOPIC]);
  assert.deepEqual(topicsOrOther(['Data']), ['Data']);
  assert.equal(matchesTopics(topicsOrOther([]), set(OTHER_TOPIC)), true);
  assert.equal(matchesTopics(topicsOrOther(['Data']), set(OTHER_TOPIC)), false);
});

test('pending feed filters survive partial catalogs and resolve against the current selection', () => {
  const pending = knownSelection(['', 'Personal', 'Deleted'], set('Curated'), true);
  assert.deepEqual(pending, set('Personal', 'Deleted'));
  assert.deepEqual(knownSelection(pending, set('Curated', 'Personal'), false), set('Personal'));
  assert.deepEqual(knownSelection(pending, set('Curated'), false), set());
  assert.deepEqual(knownSelection([], set('Personal'), false), set());
});

test('source filter URLs distinguish reserved personal names from legacy source lists', () => {
  for (const ids of [[], ['A', 'B'], ['A, B'], ['none'], ['one', 'two, three']]) {
    const params = new URLSearchParams();
    writeSourceFilter(params, new Set(ids), false);
    assert.deepEqual(readSourceFilter(new URLSearchParams(params.toString())), { none: false, ids });
  }
  assert.deepEqual(readSourceFilter(new URLSearchParams('source=none')), { none: true, ids: [] });
  assert.deepEqual(readSourceFilter(new URLSearchParams('source=A,B')), { none: false, ids: ['A', 'B'] });
});
