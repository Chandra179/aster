import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFeed, fetchFeedConditional, fetchWithRetry, limitFeedText, decodeFeedBytes, FeedError, USER_AGENT, type Source } from './feeds.ts';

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

test('limits each fetch to 100 items', () => {
  const entries = Array.from({ length: 120 }, (_, n) => `<item><title>T${n}</title><link>https://e.com/${n}</link><pubDate>${new Date(Date.UTC(2026, 0, 1) + n * 86_400_000).toUTCString()}</pubDate></item>`).join('');
  const xml = `<rss version="2.0"><channel>${entries}</channel></rss>`;
  assert.equal(parseFeed(xml, 'Many').length, 100);
});

test('truncates long summaries', () => {
  const long = 'word '.repeat(200);
  const xml = `<rss version="2.0"><channel><item><title>Long</title><link>https://e.com/l</link><pubDate>Tue, 20 Oct 2026 10:00:00 GMT</pubDate><description>${long}</description></item></channel></rss>`;
  const [item] = parseFeed(xml, 'Long');
  assert.ok(item.summary.length <= 200);
  assert.ok(item.summary.endsWith('…'));
});

test('rejects documents that are neither RSS nor Atom', () => {
  assert.throws(() => parseFeed('<html><body>Not a feed</body></html>', 'X'), /Unrecognized feed format/);
});

const src: Source = { name: 'X', siteUrl: 'https://x.example', feedUrl: 'https://x.example/feed' };

test('fetchWithRetry retries transient errors with exponential backoff, then succeeds', async () => {
  const delays: number[] = [];
  let calls = 0;
  const result = await fetchWithRetry(src, { sleep: async (ms) => void delays.push(ms) }, async () => {
    calls += 1;
    if (calls < 4) throw new FeedError('internal error', true);
    return [];
  });
  assert.deepEqual(result, []);
  assert.equal(calls, 4);
  assert.deepEqual(delays, [5000, 10000, 20000]);
});

test('fetchWithRetry gives up after 5 retries and throws the last error', async () => {
  const delays: number[] = [];
  let calls = 0;
  await assert.rejects(
    fetchWithRetry(src, { sleep: async (ms) => void delays.push(ms) }, async () => {
      calls += 1;
      throw new FeedError('HTTP 503', true);
    }),
    /HTTP 503/,
  );
  assert.equal(calls, 6, 'one attempt plus 5 retries');
  assert.deepEqual(delays, [5000, 10000, 20000, 40000, 80000]);
});

test('fetchWithRetry does not retry permanent errors', async () => {
  let calls = 0;
  await assert.rejects(
    fetchWithRetry(src, { sleep: async () => {} }, async () => {
      calls += 1;
      throw new FeedError('HTTP 404', false);
    }),
    /HTTP 404/,
  );
  assert.equal(calls, 1);
});

test('fetchWithRetry leaves a long Retry-After to the scheduler', async () => {
  const unavailable = new FeedError('HTTP 503', true, 2 * 60 * 60_000);
  await assert.rejects(
    fetchWithRetry(src, { sleep: async () => assert.fail('retry was scheduled too soon') }, async () => {
      throw unavailable;
    }),
    (error) => error === unavailable,
  );
});

const rssOf = (items: [string, string][]) =>
  `<rss version="2.0"><channel>${items.map(([t, d]) => `<item><title>${t}</title><link>https://e.com/${t}</link><pubDate>${d}</pubDate></item>`).join('')}</channel></rss>`;

async function withFetch(bodies: Record<string, string | number>, run: () => Promise<void>) {
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    const body = bodies[url];
    return typeof body === 'number' ? new Response('', { status: body }) : new Response(body);
  }) as typeof fetch;
  try {
    await run();
  } finally {
    globalThis.fetch = real;
  }
}

test('fetchFeedConditional merges extra feeds into one source, newest first, without duplicates', async () => {
  const merged: Source = { name: 'Go', siteUrl: 'https://go.dev', feedUrl: 'https://a.test/feed', extraFeedUrls: ['https://b.test/rss'] };
  await withFetch(
    {
      'https://a.test/feed': rssOf([['one', 'Mon, 12 Oct 2026 10:00:00 GMT'], ['shared', 'Tue, 20 Oct 2026 10:00:00 GMT']]),
      'https://b.test/rss': rssOf([['shared', 'Tue, 20 Oct 2026 10:00:00 GMT'], ['two', 'Wed, 21 Oct 2026 10:00:00 GMT']]),
    },
    async () => {
      const items = (await fetchFeedConditional(merged)).items!;
      assert.deepEqual(items.map((i) => i.title), ['two', 'shared', 'one']);
      assert.ok(items.every((i) => i.source === 'Go'));
    },
  );
});

test('fetchFeedConditional uses the feeds that worked when one fails, and throws only if all fail', async () => {
  const merged: Source = { name: 'Go', siteUrl: 'https://go.dev', feedUrl: 'https://a.test/feed', extraFeedUrls: ['https://b.test/rss'] };
  await withFetch({ 'https://a.test/feed': 503, 'https://b.test/rss': rssOf([['two', 'Wed, 21 Oct 2026 10:00:00 GMT']]) }, async () => {
    assert.deepEqual((await fetchFeedConditional(merged)).items!.map((i) => i.title), ['two']);
  });
  await withFetch({ 'https://a.test/feed': 503, 'https://b.test/rss': 404 }, async () => {
    await assert.rejects(fetchFeedConditional(merged), /HTTP 503/);
  });
});

test('drops entries whose link is not http(s)', () => {
  const xml = `<rss version="2.0"><channel>
    <item><title>Bad</title><link>javascript:alert(1)</link><pubDate>Tue, 28 Oct 2026 10:00:00 GMT</pubDate></item>
    <item><title>Data</title><link>data:text/html,x</link><pubDate>Tue, 28 Oct 2026 10:00:00 GMT</pubDate></item>
    <item><title>Good</title><link>https://example.com/ok</link><pubDate>Tue, 28 Oct 2026 10:00:00 GMT</pubDate></item>
  </channel></rss>`;
  assert.deepEqual(parseFeed(xml, 'S').map((i) => i.title), ['Good']);
});

test('a post gets up to two fixed topics from its tags, title and summary, else the blog label', () => {
  const item = (title: string, extra = '', desc = '') =>
    `<item><title>${title}</title><link>https://e.com/${encodeURIComponent(title)}</link><pubDate>Tue, 01 Jan 2030 00:00:00 GMT</pubDate><description>${desc}</description>${extra}</item>`;
  const xml = `<rss><channel>${[
    item('Our fleet moves', '<category>Kubernetes</category><category>DevOps</category>'),
    item('How we sped up Postgres queries'),
    item('Postgres and a database', '<category>kubernetes</category>'),
    item('Our engineering culture', '<category>engineering</category>'),
    item('Tagged unknown', '<category>Misc</category>'),
    item('Plain title', '', 'We trained a neural net with PyTorch on a GPU'),
  ].join('')}</channel></rss>`;
  const byTitle = Object.fromEntries(parseFeed(xml, 'S', 'Web and Mobile').map((i) => [i.title, i.categories]));
  assert.deepEqual(byTitle['Our fleet moves'], ['Infrastructure']);
  assert.deepEqual(byTitle['How we sped up Postgres queries'], ['Data']);
  assert.deepEqual(byTitle['Postgres and a database'], ['Data', 'Infrastructure']); // title scores 4, tag 3: both kept
  assert.deepEqual(parseFeed(`<rss><channel>${item('Kubernetes on Kubernetes', '<category>Kubernetes</category>', 'a postgres note')}</channel></rss>`, 'S')[0].categories, ['Infrastructure']); // runner-up too weak
  assert.deepEqual(byTitle['Our engineering culture'], ['Web and Mobile']);
  assert.deepEqual(byTitle['Tagged unknown'], ['Web and Mobile']);
  assert.deepEqual(byTitle['Plain title'], ['AI and ML']); // the summary counts too
  const noLabel = parseFeed(xml, 'S').find((i) => i.title === 'Tagged unknown');
  assert.equal(noLabel && 'categories' in noLabel, false);
});

test('a weak second topic is dropped, and Atom term attributes count as tags', () => {
  const entry = (extra: string) =>
    `<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>Post about Kubernetes and a database</title><link href="https://e.com/a"/><updated>2030-01-01T00:00:00Z</updated>${extra}</entry></feed>`;
  assert.deepEqual(parseFeed(entry('<category term="Machine-Learning"/><category term="llm"/><category term="AI"/>'), 'A', 'Data')[0].categories, ['AI and ML', 'AI and ML: Language and Agents']);
  assert.deepEqual(parseFeed(entry(''), 'A', 'Data')[0].categories, ['Infrastructure', 'Data']);
});

test('a feed over the size limit keeps its complete posts and still parses', () => {
  const rssItem = (i: number) => `<item><title>Post ${i}</title><link>https://x.example/${i}</link><pubDate>Tue, 20 Oct 2026 10:00:00 GMT</pubDate><description>${'d'.repeat(500)}</description></item>`;
  const big = `<?xml version="1.0"?><rss version="2.0"><channel><title>x</title>${Array.from({ length: 50 }, (_, i) => rssItem(i)).join('')}</channel></rss>`;
  const cut = limitFeedText(big, 10_000);
  assert.ok(cut.length <= 10_000 + 20);
  const items = parseFeed(cut, 'X');
  assert.ok(items.length > 5 && items.length < 50);
  assert.equal(limitFeedText(big, big.length + 1), big, 'a feed under the limit is untouched');
});

test('an Atom feed over the size limit is cut at an entry too', () => {
  const entry = (i: number) => `<entry><title>Post ${i}</title><link rel="alternate" href="https://x.example/${i}"/><updated>2026-10-20T10:00:00Z</updated><summary>${'s'.repeat(500)}</summary></entry>`;
  const big = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>x</title>${Array.from({ length: 50 }, (_, i) => entry(i)).join('')}</feed>`;
  const items = parseFeed(limitFeedText(big, 10_000), 'X');
  assert.ok(items.length > 5 && items.length < 50);
});

test('an oversized body with no complete post is an error that is not retried', () => {
  assert.throws(() => limitFeedText('x'.repeat(1000), 100), (e) => e instanceof FeedError && !e.retryable);
});

// A fetch stand-in that records the request headers and answers with whatever the test hands it.
async function withReplies(reply: (url: string, headers: Headers) => Response, run: (seen: Headers[]) => Promise<void>) {
  const real = globalThis.fetch;
  const seen: Headers[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    seen.push(headers);
    return reply(url, headers);
  }) as typeof fetch;
  try {
    await run(seen);
  } finally {
    globalThis.fetch = real;
  }
}

const oneFeed = rssOf([['one', 'Mon, 12 Oct 2026 10:00:00 GMT']]);

test('a request names the site in its User-Agent and sends the validators it was given', async () => {
  await withReplies(() => new Response(oneFeed), async (seen) => {
    await fetchFeedConditional(src, { etag: '"abc"', lastModified: 'Mon, 12 Oct 2026 10:00:00 GMT' });
    assert.equal(seen[0].get('user-agent'), USER_AGENT);
    assert.match(USER_AGENT, /aster\.chan179\.com/);
    assert.equal(seen[0].get('if-none-match'), '"abc"');
    assert.equal(seen[0].get('if-modified-since'), 'Mon, 12 Oct 2026 10:00:00 GMT');
  });
  await withReplies(() => new Response(oneFeed), async (seen) => {
    await fetchFeedConditional(src);
    assert.equal(seen[0].get('if-none-match'), null, 'nothing is sent when there is nothing to send');
    assert.equal(seen[0].get('if-modified-since'), null);
  });
});

test('the validators the server sends come back with the posts, and 304 means not modified', async () => {
  await withReplies(() => new Response(oneFeed, { headers: { etag: '"v2"', 'last-modified': 'Tue, 13 Oct 2026 10:00:00 GMT' } }), async () => {
    const fresh = await fetchFeedConditional(src);
    assert.equal(fresh.items!.length, 1);
    assert.equal(fresh.etag, '"v2"');
    assert.equal(fresh.lastModified, 'Tue, 13 Oct 2026 10:00:00 GMT');
  });
  await withReplies(() => new Response(null, { status: 304 }), async () => {
    const same = await fetchFeedConditional(src, { etag: '"v2"' });
    assert.equal(same.items, null);
    assert.equal(same.etag, '"v2"');
  });
});

test('a source with extra feeds always fetches them in full, without validators', async () => {
  const merged: Source = { name: 'Go', siteUrl: 'https://go.dev', feedUrl: 'https://a.test/feed', extraFeedUrls: ['https://b.test/rss'] };
  await withReplies(() => new Response(oneFeed), async (seen) => {
    const result = await fetchFeedConditional(merged, { etag: '"x"' });
    assert.equal(result.items!.length, 1);
    assert.ok(seen.every((h) => h.get('if-none-match') === null));
  });
});

test('a 429 is not retried, and the site\'s Retry-After is kept on the error', async () => {
  let calls = 0;
  await withReplies(() => ((calls += 1), new Response('', { status: 429, headers: { 'retry-after': '7200' } })), async () => {
    await assert.rejects(
      fetchWithRetry(src, { sleep: async () => {} }, (s) => fetchFeedConditional(s)),
      (e) => e instanceof FeedError && !e.retryable && e.retryAfterMs === 7_200_000 && e.message === 'HTTP 429',
    );
  });
  assert.equal(calls, 1, 'asked once, not six times');
  await withReplies(() => new Response('', { status: 503 }), async () => {
    await assert.rejects(fetchFeedConditional(src), (e) => e instanceof FeedError && e.retryable && e.retryAfterMs === undefined);
  });
});

test('arXiv revisions are left out and the boilerplate before the abstract is dropped', () => {
  const entry = (title: string, type: string, extra = '') =>
    `<item><title>${title}</title><link>https://arxiv.org/abs/${title}</link><pubDate>Thu, 30 Oct 2026 00:00:00 -0400</pubDate>` +
    `<description>arXiv:2510.${title}v1 Announce Type: ${type}\nAbstract: We study neural networks.</description>${extra}</item>`;
  const xml = `<rss version="2.0" xmlns:arxiv="http://arxiv.org/schemas/atom"><channel>${entry('1', 'new')}${entry('2', 'replace')}${entry('3', 'cross')}${entry('4', 'replace-cross')}${entry('5', 'new', '<arxiv:announce_type>replace</arxiv:announce_type>')}</channel></rss>`;
  const got = parseFeed(xml, 'arXiv', 'AI and ML');
  assert.deepEqual(got.map((i) => i.title).sort(), ['1', '3']);
  assert.equal(got[0].summary, 'We study neural networks.');
});

const utf16 = (text: string, be = false, bom = false) => {
  const out: number[] = bom ? (be ? [0xfe, 0xff] : [0xff, 0xfe]) : [];
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    out.push(...(be ? [code >> 8, code & 255] : [code & 255, code >> 8]));
  }
  return new Uint8Array(out);
};

test('decodes UTF-16 feeds in either byte order, with or without a byte order mark or an XML declaration', () => {
  const body = '<rss version="2.0"><channel><item><title>Việt Nam</title><link>https://example.com/a</link><pubDate>Sat, 31 Oct 2026 10:00:00 GMT</pubDate></item></channel></rss>';
  for (const text of [`<?xml version="1.0" encoding="utf-16"?>${body}`, body, `\n  ${body}`]) {
    for (const be of [false, true]) {
      for (const bom of [false, true]) {
        const got = decodeFeedBytes(utf16(text, be, bom));
        assert.equal(got, text, `${be ? 'BE' : 'LE'}${bom ? ' with BOM' : ''}: ${text.slice(0, 12)}`);
        assert.equal(parseFeed(got, 'Viet Nam News')[0]?.title, 'Việt Nam');
      }
    }
  }
});

test('leaves UTF-8 feeds alone, including a first character that is not ASCII', () => {
  assert.equal(decodeFeedBytes(new TextEncoder().encode('<rss>é</rss>')), '<rss>é</rss>');
  assert.equal(decodeFeedBytes(new TextEncoder().encode('é<rss></rss>')), 'é<rss></rss>');
  assert.equal(decodeFeedBytes(new Uint8Array([0xef, 0xbb, 0xbf, 0x3c, 0x72, 0x73, 0x73, 0x3e])), '<rss>');
  assert.equal(decodeFeedBytes(new Uint8Array()), '');
});

// ---- what a feed may ask of the parser ----

const feedWith = (description: string, head = '') =>
  `<?xml version="1.0"?>${head}<rss version="2.0"><channel><title>T</title><item><title>Post</title><link>https://example.com/p</link><pubDate>Tue, 20 Oct 2026 10:00:00 GMT</pubDate><description>${description}</description></item></channel></rss>`;
const summaryOf = (xml: string) => parseFeed(xml, 'S', undefined, { categorize: false })[0]?.summary;
// Wall-clock limits are loose on purpose: each of these takes a few milliseconds, and a parser without limits takes seconds or never ends.
const within = (ms: number, work: () => unknown) => {
  const start = performance.now();
  try {
    work();
  } catch {
    // a refusal is an answer too
  }
  assert.ok(performance.now() - start < ms, `took ${Math.round(performance.now() - start)} ms`);
};

test('a feed that carries its markup escaped, with thousands of entities, still parses', () => {
  assert.match(summaryOf(feedWith('&lt;b&gt;x&lt;/b&gt; &amp; '.repeat(3000)))!, /^x & x & x & x/);
  assert.match(summaryOf(feedWith('a&nbsp;b &copy; &hellip; &#8217; '.repeat(1500)))!, /^a b © … ’ a b/);
});

test('a feed may declare a few small entities of its own', () => {
  assert.equal(summaryOf(feedWith('a&nbsp;b &site;', '<!DOCTYPE rss [<!ENTITY nbsp "&#160;"><!ENTITY site "Example">]>')), 'a b Example');
});

test('entities that would blow a feed up are refused or cost next to nothing', () => {
  // Nested declarations that multiply by ten each level (one billion copies of "lol").
  const levels = Array.from({ length: 9 }, (_, i) => `<!ENTITY a${i + 1} "${`&a${i};`.repeat(10)}">`).join('');
  within(500, () => assert.ok((summaryOf(feedWith('&a9;', `<!DOCTYPE rss [<!ENTITY a0 "lol">${levels}]>`)) ?? '').length <= 200));
  // One big entity, used over and over.
  assert.throws(() => parseFeed(feedWith('&big;'.repeat(200), `<!DOCTYPE rss [<!ENTITY big "${'x'.repeat(5000)}">]>`), 'S'), /exceeds maximum allowed size/);
  // Thousands of declarations.
  const many = Array.from({ length: 5000 }, (_, i) => `<!ENTITY e${i} "v">`).join('');
  assert.throws(() => parseFeed(feedWith('&e1;', `<!DOCTYPE rss [${many}]>`), 'S'), /Entity count/);
});

test('an entity that points at a file or a URL is refused', () => {
  for (const target of ['SYSTEM "file:///etc/passwd"', 'SYSTEM "http://169.254.169.254/latest/meta-data/"']) {
    assert.throws(() => parseFeed(feedWith('&x;', `<!DOCTYPE rss [<!ENTITY x ${target}>]>`), 'S'), /External entities are not supported/, target);
  }
  // The PUBLIC form is not understood at all, which is a refusal too.
  assert.throws(() => parseFeed(feedWith('&x;', '<!DOCTYPE rss [<!ENTITY x PUBLIC "-//x" "http://example.com/x.ent">]>'), 'S'));
});

test('tags nested without end are refused instead of being followed', () => {
  within(500, () => assert.throws(() => parseFeed(`<rss version="2.0"><channel>${'<a>'.repeat(20_000)}</channel></rss>`, 'S'), /nested/i));
  within(500, () => assert.throws(() => parseFeed(`<rss version="2.0"><channel><item>${'<i>'.repeat(5000)}`, 'S'), /nested/i));
  // ... while the nesting of an ordinary post (XHTML in an Atom entry) is fine.
  assert.ok(summaryOf(feedWith('<div>'.repeat(30) + 'deep' + '</div>'.repeat(30))) !== undefined);
});

test('a feed whose first post is longer than the limit because of its full text is read from the descriptions', () => {
  const post = (n: number) => `<item><title>Post ${n}</title><link>https://x.example/${n}</link><pubDate>Mon, 02 Nov 2026 0${n}:00:00 GMT</pubDate><description>Short ${n}</description><content:encoded><![CDATA[${'<p>full text</p>'.repeat(4000)}]]></content:encoded></item>`;
  const feed = `<?xml version="1.0"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>T</title>${post(1)}${post(2)}</channel></rss>`;
  assert.ok(feed.length > 100_000);
  const items = parseFeed(limitFeedText(feed, 40_000), 'X');
  assert.deepEqual(items.map((i) => i.title).sort(), ['Post 1', 'Post 2']);
  assert.equal(items[0]!.summary.startsWith('Short'), true);
});

test('the hnrss boilerplate is dropped from a summary, and an Ask or Show post keeps its own text', () => {
  const rss = (desc: string) => `<?xml version="1.0"?><rss version="2.0"><channel><title>HN</title><item><title>A post</title><link>https://example.com/a</link><pubDate>Sat, 31 Oct 2026 10:00:00 GMT</pubDate><description><![CDATA[${desc}]]></description></item></channel></rss>`;
  const plain = parseFeed(rss('<p>Article URL: <a href="https://example.com/a">https://example.com/a</a></p><p>Comments URL: <a href="https://news.ycombinator.com/item?id=1">https://news.ycombinator.com/item?id=1</a></p><p>Points: 150</p><p># Comments: 42</p>'), 'Hacker News');
  assert.equal(plain[0]!.summary, '');
  const show = parseFeed(rss('<p>YouTube-style UI over 6,454 videos.</p><p>Article URL: <a href="https://hackertube.org/">https://hackertube.org/</a></p><p>Comments URL: https://news.ycombinator.com/item?id=2</p><p>Points: 90</p><p># Comments: 7</p>'), 'Hacker News');
  assert.equal(show[0]!.summary, 'YouTube-style UI over 6,454 videos.');
});

test('a title that carries its own link is shown as plain text', () => {
  const xml = `<?xml version="1.0"?><rss version="2.0"><channel><title>Sky</title><item><title>&lt;a href='https://news.sky.com/video/x'&gt;What's behind the AI tech crunch?&lt;/a&gt;</title><link>https://news.sky.com/video/x</link><pubDate>Sat, 07 Nov 2026 10:00:00 GMT</pubDate><description>Plain summary.</description></item></channel></rss>`;
  const [item] = parseFeed(xml, 'Sky News');
  assert.equal(item!.title, "What's behind the AI tech crunch?");
});
