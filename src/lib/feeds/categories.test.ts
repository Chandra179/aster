import assert from 'node:assert/strict';
import test from 'node:test';
import { SUBTOPICS, SUB_SEP, TOPICS, categorize, parentOf, topLevel, withSubtopics } from './categories.ts';

const post = (title: string, summary = '', tags: string[] = []) => ({ tags, title, summary });

test('a sub-topic is found only under a parent the post already has', () => {
  assert.deepEqual(withSubtopics(['AI and ML'], post('Red teaming and alignment of our model')), ['AI and ML', 'AI and ML: Safety and Alignment']);
  assert.deepEqual(withSubtopics(['Infrastructure'], post('Red teaming and alignment of our model')), ['Infrastructure']);
});

test('a sub-topic needs a word in the title or tags, not one passing mention in the summary', () => {
  assert.deepEqual(withSubtopics(['AI and ML'], post('Our year in review', 'We trained on a gpu once.')), ['AI and ML']);
  assert.deepEqual(withSubtopics(['AI and ML'], post('Faster GPU kernels for training')), ['AI and ML', 'AI and ML: ML Systems']);
});

test('the runner-up sub-topic is kept when it scores at least half as well, and dropped when it does not', () => {
  assert.deepEqual(withSubtopics(['AI and ML'], post('Safety of the Claude model')), ['AI and ML', 'AI and ML: Language and Agents', 'AI and ML: Safety and Alignment']);
  assert.deepEqual(withSubtopics(['AI and ML'], post('An LLM agent for support', 'with some safety work')), ['AI and ML', 'AI and ML: Language and Agents']);
});

test('running it again replaces the sub-topics instead of adding to them', () => {
  const once = withSubtopics(['AI and ML'], post('Faster GPU kernels for training'));
  assert.deepEqual(withSubtopics(once, post('Faster GPU kernels for training')), once);
});

test('topLevel drops sub-topics, parentOf names the parent, and every sub-topic belongs to a real topic', () => {
  assert.deepEqual(topLevel(['AI and ML', `AI and ML${SUB_SEP}ML Systems`, 'Data']), ['AI and ML', 'Data']);
  assert.deepEqual(topLevel(undefined), []);
  assert.equal(parentOf('AI and ML: ML Systems'), 'AI and ML');
  assert.equal(parentOf('Data'), null);
  for (const s of SUBTOPICS) assert.ok(TOPICS.includes(parentOf(s)!), s);
});

test('categorize itself never returns a sub-topic', () => {
  assert.deepEqual(topLevel(categorize(post('Faster GPU kernels for training')).categories), categorize(post('Faster GPU kernels for training')).categories);
});
