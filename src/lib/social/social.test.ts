import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classify, combine, config, fusion, preferences, rank, related, terms, type Topic } from './social.ts';
import type { StoryCard } from '../news/news.ts';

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

test('recorded card counts promote the trending seventh story without changing Coverage', () => {
  const counts = [18, 16, 14, 12, 14, 19, 15, 19];
  const cards = counts.map((_, i) => ({ id: String(i + 1), headline: 'Story ' + i, links: [] } as unknown as StoryCard));
  const signals = new Map(cards.map((card, i) => [card, {
    accounts: counts[i], discussions: 10, trending: i === 6, sampledAt: 0,
  }]));
  const mixed = combine(cards, [], 'All', undefined, signals);
  assert.equal(mixed.find((e) => e.newsRank === 7)?.socialRank, 1);
  assert.ok(mixed.findIndex((e) => e.newsRank === 7) < 6);
  assert.equal(fusion({ newsRank: 7, socialRank: 1 }), .65 / 12 + .35 / 6);
  assert.deepEqual(combine(cards, [], 'News', undefined, signals).map(e => e.card), cards);
  assert.deepEqual(combine(cards, [], 'All', undefined, signals,
    { ...config.ranking, algorithm: 'news-first' }).map(e => e.card), cards);
  assert.deepEqual(combine(cards, [], 'All', undefined, signals,
    { ...config.ranking, socialWeight: 0 }).map(e => e.card), cards);
  assert.deepEqual(combine(cards, [], 'All').map(e => e.card), cards);
});

test('standalone discussions are spaced out and Trending wins social order', () => {
  const cards = Array.from({ length: 8 }, (_, i) => ({ id: String(i), headline: 'News ' + i, links: [] } as unknown as StoryCard));
  const topics = [false, true].map((trending, i) => ({ id: String(i), headline: 'Topic ' + i,
    links: [], trending, accounts: 6, score: 1 - i } as unknown as Topic));
  const mixed = combine(cards, topics, 'All');
  assert.equal(mixed[2].topic, topics[1]);
  assert.equal(mixed[5].topic, topics[0]);
  assert.equal(combine(cards, topics, 'Social')[0].topic, topics[1]);
  assert.equal(combine(cards, topics, 'All', undefined, new Map(),
    { ...config.ranking, maxStories: 4, socialSlots: 1 }).length, 4);
  assert.equal(rank(6, 6, 0, 4, 0, false).score, rank(6, 0, 0, 4, 0, false).score);
});
