import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchFeedConditional, FeedError, type Source } from './feeds.ts';
import { isRedditListing, parseRedditListing } from './reddit.ts';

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

test('images, videos, galleries, crossposts and Reddit pages are not articles', () => {
  const items = parseRedditListing(
    listing(
      post({ title: 'img', url: 'https://i.redd.it/abc.png' }),
      post({ title: 'vid', url: 'https://v.redd.it/abc', is_video: true }),
      post({ title: 'gal', url: 'https://www.reddit.com/gallery/abc', is_gallery: true }),
      post({ title: 'xpost', crosspost_parent: 't3_abc' }),
      post({ title: 'thread', url: 'https://www.reddit.com/r/x/comments/abc/' }),
      post({ title: 'article', url: 'https://blog.example.com/p?a=1&b=2' }),
    ),
    'r/x',
    1,
  );
  assert.deepEqual(items.map((i) => i.title), ['article']);
});

test('the summary names the discussion', () => {
  const [item] = parseRedditListing(listing(post()), 'r/devops', 1);
  assert.match(item.summary, /reddit\.com\/r\/devops\/x$/);
});

const source: Source = { name: 'r/x', siteUrl: 'https://www.reddit.com/r/x/', feedUrl: 'https://www.reddit.com/r/x/top.json?t=day&raw_json=1', minScore: 10 };
async function withFetch<T>(reply: (url: string, init?: RequestInit) => Response, run: () => Promise<T>): Promise<T> {
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => reply(url, init)) as typeof fetch;
  try {
    return await run();
  } finally {
    globalThis.fetch = real;
  }
}

test('a Reddit source is read from its JSON listing, with the etag kept', async () => {
  const res = await withFetch(() => Response.json(listing(post()), { headers: { etag: '"e1"' } }), () => fetchFeedConditional(source));
  assert.equal(res.items?.length, 1);
  assert.equal(res.etag, '"e1"');
});

test('not modified, a block, a rate limit and an HTML page each end the read as the right error', async () => {
  const notModified = await withFetch(() => new Response(null, { status: 304 }), () => fetchFeedConditional(source, { etag: '"e1"' }));
  assert.equal(notModified.items, null);
  const blocked = await withFetch(() => new Response('no', { status: 403 }), () => fetchFeedConditional(source)).catch((e) => e);
  assert.ok(blocked instanceof FeedError && blocked.message === 'HTTP 403' && !blocked.retryable);
  const limited = await withFetch(() => new Response('slow', { status: 429, headers: { 'retry-after': '120' } }), () => fetchFeedConditional(source)).catch((e) => e);
  assert.ok(limited instanceof FeedError && limited.message === 'HTTP 429' && limited.retryAfterMs === 120_000);
  const html = await withFetch(() => new Response('<html>blocked</html>'), () => fetchFeedConditional(source)).catch((e) => e);
  assert.ok(html instanceof FeedError && /blocked/.test(html.message) && !html.retryable);
  const huge = await withFetch(() => new Response(' '.repeat(400_001)), () => fetchFeedConditional(source)).catch((e) => e);
  assert.ok(huge instanceof FeedError && /too large/.test(huge.message));
});

test('Reddit is asked with its own User-Agent', async () => {
  let seen = '';
  await withFetch((_url, init) => { seen = String((init?.headers as Record<string, string>)['user-agent']); return Response.json(listing(post())); }, () => fetchFeedConditional(source));
  assert.match(seen, /^cloudflare-worker:com\.chan179\.aster:v\d+ /);
});

test('a Reddit RSS feed is read like any feed, with the Reddit User-Agent', async () => {
  let seen = '';
  const atom = '<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>r/x</title><entry><title>Hello</title><link href="https://www.reddit.com/r/x/comments/1/hello/"/><updated>2026-11-01T00:00:00+00:00</updated><content type="html">&lt;p&gt;hi&lt;/p&gt;</content></entry></feed>';
  const rss: Source = { name: 'r/x', siteUrl: 'https://www.reddit.com/r/x/', feedUrl: 'https://www.reddit.com/r/x/top/.rss?t=day' };
  const res = await withFetch((_url, init) => { seen = String((init?.headers as Record<string, string>)['user-agent']); return new Response(atom); }, () => fetchFeedConditional(rss));
  assert.equal(res.items?.length, 1);
  assert.match(seen, /^cloudflare-worker:/);
});
