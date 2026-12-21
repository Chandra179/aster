import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GENERAL_ERROR, publicError } from './public-error.ts';
import { publicSources } from './store.ts';

test('the messages this code writes are kept', () => {
  for (const message of [
    'HTTP 404',
    'HTTP 503',
    'Feed is larger than 100 KB and has no complete post to keep',
    'Unrecognized feed format (expected RSS 2.0 or Atom)',
    'Could not be read in time. The feed may be too large.',
    'No feed URL configured',
    'Not fetched yet',
  ]) {
    assert.equal(publicError(message), message);
  }
});

test('the text of a network or runtime exception is not published', () => {
  for (const raw of ['connect ECONNREFUSED 10.0.0.5:443', 'TLS peer\'s certificate is not trusted; reason = self signed certificate', 'Network connection lost.', 'HTTP 404 at https://internal.example/feed?token=abc', 'TypeError: x is not a function']) {
    assert.equal(publicError(raw), GENERAL_ERROR, raw);
  }
  assert.equal(publicError('The operation was aborted due to timeout'), 'The site did not answer in time');
  assert.equal(publicError('Timed out'), 'The site did not answer in time');
});

test('nothing stays nothing', () => {
  assert.equal(publicError(undefined), null);
  assert.equal(publicError(null), null);
  assert.equal(publicError(''), null);
});

test('the source list of /reads.json carries the cleaned text, and the stored state keeps the full one', () => {
  const lines = new Map([['A', { meta: { name: 'A', ok: false, error: 'connect ECONNREFUSED 10.0.0.5:443', checkedAt: '2026-10-20T00:00:00.000Z', count: 0 }, posts: '[]\t[]\t[]' }]]);
  const [a, b] = publicSources([{ name: 'A', siteUrl: 'https://a.example', feedUrl: 'https://a.example/feed' }, { name: 'B', siteUrl: 'https://b.example', feedUrl: 'https://b.example/feed' }], lines);
  assert.equal(a!.error, GENERAL_ERROR);
  assert.equal(b!.error, 'Not fetched yet');
  assert.equal(lines.get('A')!.meta.error, 'connect ECONNREFUSED 10.0.0.5:443');
});
