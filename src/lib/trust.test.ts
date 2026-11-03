import assert from 'node:assert/strict';
import test from 'node:test';
import sources from '../data/sources.json' with { type: 'json' };
import newsSources from '../data/news-sources.json' with { type: 'json' };
import envSources from '../data/environment-sources.json' with { type: 'json' };
import inventionSources from '../data/invention-sources.json' with { type: 'json' };
import { buildTrustMap, dedupeByLink, storyTrustNote, tierOfPost, trustOf } from './trust.ts';

const map = buildTrustMap([
  { name: 'Hacker News', trust: 'community' },
  { name: 'Xinhua', outlet: 'Xinhua Agency', trust: 'state' },
  { name: 'Earth.Org', trust: 'promotional' },
  { name: 'BBC', trust: 'nonsense' },
  { name: 'Go' },
]);

test('a tier is kept by feed name and by outlet; unknown or missing tiers are dropped', () => {
  assert.deepEqual(map, { 'Hacker News': 'community', Xinhua: 'state', 'Xinhua Agency': 'state', 'Earth.Org': 'promotional' });
  assert.equal(trustOf('toString'), undefined);
});

test('a post is labelled by its source, but never when it comes from a personal feed', () => {
  assert.equal(tierOfPost(map, 'Hacker News', []), 'community');
  assert.equal(tierOfPost(map, 'Hacker News', ['Hacker News']), undefined);
  assert.equal(tierOfPost(map, 'Hacker News', new Set(['Hacker News'])), undefined);
  assert.equal(tierOfPost(map, 'Go', []), undefined);
  assert.equal(tierOfPost(map, 'constructor', []), undefined);
});

test('a story with no edited outlet says so; one edited outlet silences the note', () => {
  assert.equal(storyTrustNote(['Xinhua', 'Xinhua Agency'], map), 'No edited outlet: state media only');
  assert.equal(storyTrustNote(['Xinhua', 'Earth.Org'], map), 'No edited outlet: state media, promotional only');
  assert.equal(storyTrustNote(['Xinhua', 'BBC'], map), '');
  assert.equal(storyTrustNote([], map), '');
});

test('the same article under several sources is listed once, under the most trusted one', () => {
  const items = [
    { link: 'https://a/1', source: 'r/programming' },
    { link: 'https://a/2', source: 'r/rust' },
    { link: 'https://a/1', source: 'Go' },
    { link: 'https://a/2', source: 'r/golang' },
  ];
  const m = buildTrustMap([{ name: 'r/programming', trust: 'community' }, { name: 'r/rust', trust: 'community' }, { name: 'r/golang', trust: 'community' }]);
  assert.deepEqual(dedupeByLink(items, m), [{ link: 'https://a/2', source: 'r/rust' }, { link: 'https://a/1', source: 'Go' }]);
});

test('every tier written in a source file is a real one', () => {
  for (const s of [...sources, ...newsSources, ...envSources, ...inventionSources] as { name: string; trust?: string }[]) {
    if (s.trust !== undefined) assert.ok(trustOf(s.trust), `${s.name} has an unknown trust tier "${s.trust}"`);
  }
});
