import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkFeedUrl } from './feed-url.ts';

const ok = (raw: string) => checkFeedUrl(raw).ok;

test('plain public https addresses pass, with the fragment dropped', () => {
  assert.deepEqual(checkFeedUrl('https://blog.example.co.uk/feed.xml#top'), { ok: true, url: 'https://blog.example.co.uk/feed.xml' });
  assert.ok(ok('  https://example.com/rss  '));
  assert.ok(ok('https://bücher.example/feed'), 'an international name is punycoded by URL');
  assert.ok(ok('https://example.xn--p1ai/feed'), 'a punycode top level is a real top level');
});

test('IP addresses, bare and internal names, ports, credentials and other schemes are refused', () => {
  for (const raw of [
    'http://example.com/feed',
    'https://localhost/feed',
    'https://intranet/feed',
    'https://printer.local/feed',
    'https://service.internal/feed',
    'https://10.0.0.1/feed',
    'https://2130706433/feed',
    'https://[::1]/feed',
    'https://a.b/feed',
    'https://exa_mple.com/feed',
    'https://-bad.example.com/feed',
    'https://example.com:8443/feed',
    'https://user:pass@example.com/feed',
    'javascript:alert(1)',
    'not a url',
    '',
  ]) {
    assert.equal(ok(raw), false, raw);
  }
  assert.equal(ok(`https://example.com/${'a'.repeat(2100)}`), false, 'too long');
});
