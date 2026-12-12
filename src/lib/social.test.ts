import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classify, combine, preferences, rank, related, terms, type Topic } from './social.ts';
import type { StoryCard } from './news.ts';

test('preference recovery, entity localization and event matching across languages', () => {
  assert.deepEqual(preferences('invalid'), { mode: 'All', regions: ['global', 'id'] });
  assert.deepEqual(preferences('{"mode":"Social","regions":["id","gone"]}'), { mode: 'Social', regions: ['id'] });
  assert.deepEqual(classify('Banjir besar di London', ['id']), []);
  assert.deepEqual(classify('South Jakarta flooding', ['en']), ['id']);
  assert.deepEqual(classify('London flood', ['en']), ['global']);
  assert.ok(related(terms('South Jakarta flooding'), terms('Banjir Jakarta Selatan')));
  assert.ok(!related(terms('South Jakarta city council'), terms('Banjir Jakarta Selatan')));
  assert.equal(rank(6, 5, 1, 4, 0, false).trending, false);
  assert.equal(rank(6, 5, 1, 4, 0, true).trending, true);
  assert.equal(rank(6, 5, 3, 4, 0, true).trending, false);
});

test('news order, mixed quotas, filling missing slots and exact shared links', () => {
  const news = Array.from({ length: 8 }, (_, i) => ({ id: String(i), headline: 'Article ' + i, links: ['https://example.org/' + i] } as StoryCard));
  const social = Array.from({ length: 9 }, (_, i) => ({ id: String(i), headline: 'Social ' + i, links: i ? [] : ['https://example.org/0'] } as Topic));
  assert.deepEqual(combine(news, social, 'News').map((e) => e.card), news);
  const mixed = combine(news, social, 'All');
  assert.equal(mixed.length, 8);
  assert.equal(mixed.filter((e) => e.card).length, 6);
  assert.equal(mixed[0].topic, social[0]);
  assert.equal(combine(news, [], 'All').length, 8);
  assert.equal(combine([], social, 'All').length, 8);
  assert.equal(combine(news, social, 'Social')[0].card, news[0]);
});

test('semantic merges still require shared event terms', () => {
  const card = { links: [], headline: 'Earthquake hits Bali coast' } as unknown as StoryCard;
  const topic = { links: [], headline: 'Bali earthquake shakes hotels tourist areas' } as unknown as Topic;
  assert.equal(combine([card], [topic], 'All', () => false).length, 2);
  assert.equal(combine([card], [topic], 'All', () => true).length, 1);
  assert.equal(combine([card], [{ ...topic, headline: 'Bali tourism changes' }], 'All', () => true).length, 2);
});
