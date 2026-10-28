import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFeed } from './feeds.ts';

const rss = `<?xml version="1.0"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>Example</title>
    <item>
      <title>Older &amp; wiser</title>
      <link>https://example.com/older</link>
      <pubDate>Mon, 12 Oct 2026 10:00:00 GMT</pubDate>
      <description>&lt;p&gt;Hello &lt;b&gt;world&lt;/b&gt;&lt;/p&gt;</description>
    </item>
    <item>
      <title>Newest</title>
      <link>https://example.com/newest</link>
      <pubDate>Tue, 20 Oct 2026 10:00:00 GMT</pubDate>
      <description>Plain summary</description>
    </item>
    <item>
      <link>https://example.com/no-title</link>
      <pubDate>Tue, 20 Oct 2026 10:00:00 GMT</pubDate>
    </item>
    <item>
      <title>Bad date</title>
      <link>https://example.com/bad-date</link>
      <pubDate>not a date</pubDate>
    </item>
  </channel>
</rss>`;

const atom = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Example</title>
  <entry>
    <title>Atom post</title>
    <link rel="self" href="https://example.com/feed.xml"/>
    <link rel="alternate" href="https://example.com/atom-post"/>
    <published>2026-10-15T08:00:00Z</published>
    <summary type="html">&lt;div&gt;Summary &lt;em&gt;text&lt;/em&gt;&lt;/div&gt;</summary>
  </entry>
</feed>`;

test('parses RSS 2.0 items, drops invalid entries, and sorts newest first', () => {
  const items = parseFeed(rss, 'Example');
  assert.deepEqual(items.map((i) => i.title), ['Newest', 'Older & wiser']);
  assert.equal(items[0].source, 'Example');
  assert.equal(items[0].link, 'https://example.com/newest');
});

test('strips HTML from summaries', () => {
  const items = parseFeed(rss, 'Example');
  assert.equal(items[1].summary, 'Hello world');
});

test('parses Atom entries and prefers the alternate link', () => {
  const [item] = parseFeed(atom, 'Atom Source');
  assert.equal(item.title, 'Atom post');
  assert.equal(item.link, 'https://example.com/atom-post');
  assert.equal(item.summary, 'Summary text');
  assert.equal(item.date.toISOString(), '2026-10-15T08:00:00.000Z');
});

test('limits each source to 10 items', () => {
  const entries = Array.from({ length: 15 }, (_, n) => `<item><title>T${n}</title><link>https://e.com/${n}</link><pubDate>Tue, ${String(n + 1).padStart(2, '0')} Oct 2026 10:00:00 GMT</pubDate></item>`).join('');
  const xml = `<rss version="2.0"><channel>${entries}</channel></rss>`;
  assert.equal(parseFeed(xml, 'Many').length, 10);
});

test('truncates long summaries', () => {
  const long = 'word '.repeat(200);
  const xml = `<rss version="2.0"><channel><item><title>Long</title><link>https://e.com/l</link><pubDate>Tue, 20 Oct 2026 10:00:00 GMT</pubDate><description>${long}</description></item></channel></rss>`;
  const [item] = parseFeed(xml, 'Long');
  assert.ok(item.summary.length <= 300);
  assert.ok(item.summary.endsWith('…'));
});

test('rejects documents that are neither RSS nor Atom', () => {
  assert.throws(() => parseFeed('<html><body>Not a feed</body></html>', 'X'), /Unrecognized feed format/);
});
