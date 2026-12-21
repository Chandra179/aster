import assert from 'node:assert/strict';
import { matchesStory, storyQuery } from './bluesky.ts';

assert.equal(storyQuery('Senate passes funding bill to avert US government shutdown',
  ['Senate funding bill approved', 'Senate passes funding bill']), 'senate funding bill');
assert.equal(storyQuery('Prabowo dan Prabowo soal Danantara', []), 'prabowo danantara');
assert.equal(storyQuery('Live updates: 2026', []), null);
const post = { text: 'Other news', author: 'senate.funding', accounts: 1, posts: [] };
assert.equal(matchesStory('senate funding bill', post), false);
assert.equal(matchesStory('senate funding bill', { ...post, text: 'Senate race' }), false);
assert.equal(matchesStory('senate funding bill', { ...post, external: { url: 'https://example.org', title: 'The funding bill' } }), true);
