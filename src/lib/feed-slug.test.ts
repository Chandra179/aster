import test from 'node:test';
import assert from 'node:assert/strict';
import { blogFeedPath, feedSlug, topicFeedPath } from './feed-slug.ts';

test('names become plain addresses', () => {
  assert.equal(feedSlug('AI and ML'), 'ai-and-ml');
  assert.equal(feedSlug('Hugging Face'), 'hugging-face');
  assert.equal(feedSlug('  Café & Co.  '), 'cafe-co');
  assert.equal(topicFeedPath('Web and Mobile'), '/reads/topic/web-and-mobile.xml');
  assert.equal(topicFeedPath('Other'), '/reads/topic/other.xml');
  assert.equal(blogFeedPath('Hacker News'), '/reads/blog/hacker-news.xml');
});
