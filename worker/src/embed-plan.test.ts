import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AI_BATCH, estimateTokens, postText } from './ai-classify.ts';
import { EMBED_RETRY_MS, planEmbedding, tokensLeft } from './embed-plan.ts';

const NOW = Date.UTC(2026, 9, 31, 12);
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const MIN = 60 * 1000;
// "Post n. About n" is 14 characters or so: 4 estimated tokens.
const post = (n: number) => ({ title: `Post ${n}`, summary: `About ${n}` });
const cost = (n: number) => estimateTokens([postText(post(n))]);
const posts = (count: number) => Array.from({ length: count }, (_, n) => post(n));
const titles = (list: { title: string }[]) => list.map((p) => p.title);

test('tokensLeft counts only today\'s use', () => {
  assert.equal(tokensLeft(undefined, '2026-10-31', 1000), 1000);
  assert.equal(tokensLeft({ day: '2026-10-31', tokens: 300 }, '2026-10-31', 1000), 700);
  assert.equal(tokensLeft({ day: '2026-10-30', tokens: 999_999 }, '2026-10-31', 1000), 1000, 'yesterday does not count');
  assert.equal(tokensLeft({ day: '2026-10-31', tokens: 5000 }, '2026-10-31', 1000), 0, 'never below zero');
});

test('fresh is the newest posts that never failed, one batch at most', () => {
  const plan = planEmbedding(posts(AI_BATCH + 7), () => undefined, NOW, 1_000_000);
  assert.equal(plan.fresh.length, AI_BATCH);
  assert.deepEqual(titles(plan.fresh).slice(0, 2), ['Post 0', 'Post 1']);
  assert.equal(plan.retry, null);
});

test('fresh stops where the ceiling stops, keeping the newest', () => {
  const plan = planEmbedding(posts(10), () => undefined, NOW, cost(0) * 3 + 1);
  assert.deepEqual(titles(plan.fresh), ['Post 0', 'Post 1', 'Post 2']);
  assert.deepEqual(planEmbedding(posts(10), () => undefined, NOW, 0), { fresh: [], retry: null });
});

test('a post that failed is left out of the batch until the wait is over, then tried alone', () => {
  const failed = new Map([['Post 1', ago(5 * MIN)]]);
  const wait = planEmbedding(posts(3), (p) => failed.get(p.title), NOW, 1_000_000);
  assert.deepEqual(titles(wait.fresh), ['Post 0', 'Post 2']);
  assert.equal(wait.retry, null, 'the wait is not over');
  failed.set('Post 1', ago(EMBED_RETRY_MS + MIN));
  const due = planEmbedding(posts(3), (p) => failed.get(p.title), NOW, 1_000_000);
  assert.deepEqual(titles(due.fresh), ['Post 0', 'Post 2'], 'it is not back in the batch');
  assert.equal(due.retry?.title, 'Post 1');
});

test('only one failed post is retried per run, the one that has waited longest', () => {
  const failed = new Map([
    ['Post 0', ago(30 * MIN)],
    ['Post 1', ago(90 * MIN)],
    ['Post 2', ago(60 * MIN)],
  ]);
  const plan = planEmbedding(posts(3), (p) => failed.get(p.title), NOW, 1_000_000);
  assert.deepEqual(plan.fresh, []);
  assert.equal(plan.retry?.title, 'Post 1');
});

test('fresh and retry together stay within the ceiling', () => {
  const failed = new Map([['Post 5', ago(60 * MIN)]]);
  const tight = planEmbedding(posts(6), (p) => failed.get(p.title), NOW, cost(0) * 5 + 1);
  assert.equal(tight.fresh.length, 5);
  assert.equal(tight.retry, null, 'no room left for the retry');
  const roomy = planEmbedding(posts(6), (p) => failed.get(p.title), NOW, cost(0) * 6 + 1);
  assert.equal(roomy.fresh.length, 5);
  assert.equal(roomy.retry?.title, 'Post 5');
});
