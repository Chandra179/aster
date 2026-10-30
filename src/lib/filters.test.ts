import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesTopics, visibleTopics } from './filters.ts';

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
