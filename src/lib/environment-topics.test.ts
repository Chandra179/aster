import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ENV_TOPICS, envTopic } from './environment-topics.ts';

const topic = (title: string, summary = '') => envTopic({ title, summary });

test('picks the topic a post is about', () => {
  assert.equal(topic('Wildfire smoke closes schools across the province'), 'Wildfires');
  assert.equal(topic('Carbon monoxide levels spike over the city'), 'Air quality');
  assert.equal(topic('Typhoon makes landfall as floods spread'), 'Extreme weather');
  assert.equal(topic('Coral reef bleaching hits a record'), 'Oceans and ice');
  assert.equal(topic('Deforestation in the Amazon rises again'), 'Forests and land');
  assert.equal(topic('Orangutan habitat shrinks as poaching grows'), 'Biodiversity');
  assert.equal(topic('Solar and wind overtake coal in power mix'), 'Emissions and energy');
  assert.equal(topic('COP17 delivers fragile deal to boost conservation and funding'), 'Biodiversity');
  assert.equal(topic('Negotiators trade blame at climate talks'), 'Climate policy');
});

test('a word in the title outweighs the summary, and words match whole', () => {
  assert.equal(topic('Wildfire season begins', 'flood flood flood'), 'Wildfires');
  // "dam" must not match inside "damage", and "ai" style short stems must not match inside other words.
  assert.equal(topic('Storm damage is costly'), 'Extreme weather');
});

test('a post nothing matches is Other, and every topic is listed', () => {
  assert.equal(topic('A quiet Tuesday'), 'Other');
  assert.equal(ENV_TOPICS.at(-1), 'Other');
  assert.equal(new Set(ENV_TOPICS).size, ENV_TOPICS.length);
});
