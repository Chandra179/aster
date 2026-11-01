import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ENV_FINE_TOPICS, ENV_GROUP_OF, ENV_TOPICS, envTopic, envTopics, MAX_ENV_TOPICS } from './environment-topics.ts';

const topic = (title: string, summary = '') => envTopic({ title, summary });

test('picks the topic a post is about', () => {
  assert.equal(topic('Wildfire smoke closes schools across the province'), 'Climate and weather');
  assert.equal(topic('Carbon monoxide levels spike over the city'), 'Pollution and water');
  assert.equal(topic('Typhoon makes landfall as floods spread'), 'Climate and weather');
  assert.equal(topic('Coral reef bleaching hits a record'), 'Nature and land');
  assert.equal(topic('Deforestation in the Amazon rises again'), 'Nature and land');
  assert.equal(topic('Orangutan habitat shrinks as poaching grows'), 'Nature and land');
  assert.equal(topic('Solar and wind overtake coal in power mix'), 'Energy and policy');
  assert.equal(topic('COP17 delivers fragile deal to boost conservation and funding'), 'Nature and land');
  assert.equal(topic('Negotiators trade blame at climate talks'), 'Energy and policy');
});

test('a word in the title outweighs the summary, and words match whole', () => {
  assert.equal(topic('Wildfire season begins', 'coal coal'), 'Climate and weather');
  // "dam" must not match inside "damage", and "ai" style short stems must not match inside other words.
  assert.equal(topic('Storm damage is costly'), 'Climate and weather');
});

test('every fine topic belongs to exactly one group, and no group names a missing topic', () => {
  assert.deepEqual(Object.keys(ENV_GROUP_OF).sort(), [...ENV_FINE_TOPICS].sort());
  assert.deepEqual([...new Set(Object.values(ENV_GROUP_OF))], ENV_TOPICS.slice(0, -1));
});

test('a post nothing matches is Other, and every topic is listed', () => {
  assert.equal(topic('A quiet Tuesday'), 'Other');
  assert.equal(ENV_TOPICS.at(-1), 'Other');
  assert.equal(new Set(ENV_TOPICS).size, ENV_TOPICS.length);
});

test('a post about two things gets both topics, the stronger first, and no more than the cap', () => {
  assert.deepEqual(envTopics({ title: 'Wildfire smoke sends air quality to its worst level' }), ['Climate and weather', 'Pollution and water']);
  // All three groups score the same from the title. A tie goes to the more specific group (not the chip order), so the broad
  // Energy and policy comes last and is the one the cap cuts.
  const title = 'Wildfire smoke, flood and coal plant pollution hit the region';
  assert.deepEqual(envTopics({ title }), ['Climate and weather', 'Pollution and water']);
  assert.equal(MAX_ENV_TOPICS, 2);
  assert.deepEqual(envTopics({ title }, 3), ['Climate and weather', 'Pollution and water', 'Energy and policy']);
});

test('a weak second topic is not added, and one topic is always kept', () => {
  // One summary word (score 1) is not enough for a second topic; the title decides.
  assert.deepEqual(envTopics({ title: 'Wildfire season begins', summary: 'A storm is expected.' }), ['Climate and weather']);
  // A single weak hit still gives its topic, as before.
  assert.deepEqual(envTopics({ title: 'A quiet Tuesday', summary: 'A storm passed.' }), ['Climate and weather']);
  assert.deepEqual(envTopics({ title: 'A quiet Tuesday' }), ['Other']);
});

test('a cap of 1 gives every post a single topic, as the first version did', () => {
  assert.deepEqual(envTopics({ title: 'Wildfire smoke sends air quality to its worst level' }, 1), ['Climate and weather']);
  assert.equal(envTopic({ title: 'Wildfire smoke sends air quality to its worst level' }), 'Climate and weather');
});

// Real Environment posts (from the live /api/news on 1 Nov 2026), each with the topics a reader would accept as the main one.
// The labels are a first pass, not a ground truth: they exist so a change to the word lists shows what it moved.
import labels from '../../worker/eval/environment-labels.json' with { type: 'json' };

test('real posts land under a topic a reader would accept, and few fall under Other', () => {
  const wrong = labels.filter((l) => !l.accept.map((a) => ENV_GROUP_OF[a] ?? a).includes(envTopics(l)[0]!)).map((l) => l.title);
  assert.deepEqual(wrong, []);
  const other = labels.filter((l) => envTopics(l)[0] === 'Other').length;
  assert.ok(other / labels.length < 0.25, `${other} of ${labels.length} fall under Other`);
});
