import assert from 'node:assert/strict';
import test from 'node:test';
import { isRedditListing, parseRedditListing } from './reddit.ts';
import { trustOf } from './trust.ts';

const post = (over: Record<string, unknown> = {}) => ({
  data: { title: 'A Kubernetes outage postmortem', url: 'https://example.com/a', permalink: '/r/devops/x', created_utc: 1_700_000_000, score: 120, num_comments: 9, is_self: false, stickied: false, over_18: false, ...over },
});
const listing = (...children: unknown[]) => ({ data: { children } });

test('only Reddit .json listings are read as Reddit', () => {
  assert.equal(isRedditListing('https://www.reddit.com/r/programming/top.json?t=day'), true);
  assert.equal(isRedditListing('https://www.reddit.com/r/programming/.rss'), false);
  assert.equal(isRedditListing('https://example.com/x.json'), false);
  assert.equal(isRedditListing('https://notreddit.com/x.json'), false);
});

test('keeps link posts above the score, linking to the article', () => {
  const items = parseRedditListing(listing(post(), post({ title: 'low', score: 3 }), post({ title: 'text', is_self: true }), post({ title: 'pinned', stickied: true }), post({ title: 'nsfw', over_18: true }), post({ title: 'bad', url: 'javascript:alert(1)' })), 'r/devops', 50, 'Infrastructure');
  assert.equal(items.length, 1);
  assert.equal(items[0].link, 'https://example.com/a');
  assert.equal(items[0].source, 'r/devops');
  assert.equal(items[0].date.toISOString(), '2023-11-14T22:13:20.000Z');
  assert.match(items[0].summary, /120 points, 9 comments/);
});

test('a body that is not a listing is an error', () => {
  assert.throws(() => parseRedditListing({ error: 403 }, 'r/x', 1));
});

test('trust tiers: only known ones count', () => {
  assert.equal(trustOf('state'), 'state');
  assert.equal(trustOf('toString'), undefined);
  assert.equal(trustOf(undefined), undefined);
});
