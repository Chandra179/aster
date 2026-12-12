import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePosts, searchBluesky } from './bluesky.ts';

const now = Date.parse('2026-12-12T00:00:00Z');
const post = {
  uri: 'at://did:plc:abc/app.bsky.feed.post/123',
  author: { handle: 'example.id', did: 'did:plc:abc' },
  record: { $type: 'app.bsky.feed.post', text: 'Jakarta\n  update', createdAt: new Date(now).toISOString() },
};

test('Bluesky validates identity, dates and labels, skips replies and deduplicates', () => {
  const items = parsePosts({ posts: [
    null, {}, post, post, { ...post, uri: 'https://example.com' },
    { ...post, author: { ...post.author, did: 'did:plc:def' }, uri: post.uri + '4' },
    { ...post, labels: [{ val: 'porn' }], uri: post.uri + '5' },
    { ...post, record: { ...post.record, reply: {} }, uri: post.uri + '6' },
    { ...post, record: { ...post.record, createdAt: '2025-01-01' }, uri: post.uri + '7' },
  ] }, now);
  assert.equal(items.length, 1);
  assert.equal(items[0].title, '@example.id · Jakarta update');
  assert.equal(items[0].link, 'https://bsky.app/profile/did:plc:abc/post/123');
  assert.throws(() => parsePosts({}, now));
});

const request = (q: unknown, origin = 'https://aster.example') => new Request('https://aster.example/api/bluesky', {
  method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ q }),
});
const allow = { limit: async () => ({ success: true }) };

test('search normalizes the submitted words and only calls the fixed public API', async () => {
  let upstream = '';
  const result = await searchBluesky(request('  Ｂandung   hujan  '), allow, async (url) => {
    upstream = url;
    return Response.json({ posts: [post] });
  }, now);
  const url = new URL(upstream);
  assert.equal(url.origin + url.pathname, 'https://api.bsky.app/xrpc/app.bsky.feed.searchPosts');
  assert.equal(url.searchParams.get('q'), 'Bandung hujan');
  assert.equal(url.searchParams.get('sort'), 'latest');
  assert.equal(url.searchParams.get('limit'), '25');
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await result.json(), { items: parsePosts({ posts: [post] }, now) });
});

test('rejects invalid terms, cross-site requests and excess traffic before upstream fetch', async () => {
  let calls = 0;
  const get = async () => { calls++; return Response.json({ posts: [] }); };
  for (const q of [' ', 'x', 'a'.repeat(101), 'from:someone', 'https://site', 'test&limit=42', 'a OR b', 'hello\nworld', {}, null]) {
    assert.equal((await searchBluesky(request(q), allow, get)).status, 400);
  }
  assert.equal((await searchBluesky(request('a'.repeat(600)), allow, get)).status, 413);
  assert.equal((await searchBluesky(request('demo', 'https://elsewhere.example'), allow, get)).status, 403);
  assert.equal((await searchBluesky(request('demo'), { limit: async () => ({ success: false }) }, get)).status, 429);
  assert.equal((await searchBluesky(request('demo'), undefined, get)).status, 503);
  assert.equal(calls, 0);
});

test('distinguishes empty results from upstream authentication and quota failures', async () => {
  const run = (res: Response) => searchBluesky(request('Jakarta'), allow, async () => res);
  assert.deepEqual(await (await run(Response.json({ posts: [] }))).json(), { items: [] });
  const rejected = await run(new Response('', { status: 403 }));
  assert.equal(rejected.status, 502);
  assert.equal(rejected.headers.get('X-Bluesky-Error'), 'upstream 403');
  assert.equal((await run(new Response('bad JSON'))).headers.get('X-Bluesky-Error'), 'response');
  const offline = await searchBluesky(request('Jakarta'), allow, async () => { throw new Error('offline'); });
  assert.equal(offline.headers.get('X-Bluesky-Error'), 'connection');
  assert.equal((await run(new Response('', { status: 401 }))).status, 502);
  assert.equal((await run(new Response('', { status: 429 }))).status, 429);
});

test('uses Workers-compatible manual redirects and rejects a redirect without following it', async () => {
  let calls = 0;
  const response = await searchBluesky(request('London'), allow, async (_url, init) => {
    calls++;
    assert.equal(init.redirect, 'manual');
    return Response.redirect('https://elsewhere.example/', 302);
  });
  assert.equal(calls, 1);
  assert.equal(response.status, 502);
  assert.equal(response.headers.get('X-Bluesky-Error'), 'upstream 302');
});

test('cleans publisher shares, reads link cards and counts distinct accounts by article', () => {
  const url = 'https://katadata.co.id/berita/prabowo';
  const headline = 'Prabowo Bela Kinerja Danantara';
  const first = { ...post, record: { ...post.record, text: headline + ' - ' + url } };
  const second = {
    ...post, uri: 'at://did:plc:def/app.bsky.feed.post/2',
    author: { handle: 'other.id', did: 'did:plc:def' },
    record: { ...post.record, text: 'www.katadata.co.id/berita/…' },
    embed: { external: { uri: url + '#news', title: headline } },
  };
  const [group] = parsePosts({ posts: [second, first, first, { ...first, uri: first.uri + '4' }] }, now);
  assert.equal(group.discussion.accounts, 2);
  assert.equal(group.discussion.posts.length, 3);
  assert.equal(group.discussion.author, 'other.id');
  assert.equal(group.discussion.external?.title, headline);
  assert.equal(group.summary, '');
  assert.equal(group.discussion.external?.url, url);
  assert.equal(parsePosts({ posts: [first] }, now)[0].discussion.text, headline);
});

test('drops bare URLs, keeps commentary and ignores unsafe previews', () => {
  for (const text of ['www.ungkit.com/2026/pres...', 'https://example.org/news', 'example.org/news…', 'example.org']) {
    assert.deepEqual(parsePosts({ posts: [{ ...post, record: { ...post.record, text } }] }, now), []);
  }
  const [item] = parsePosts({ posts: [{ ...post, embed: { external: { uri: 'javascript:alert(1)', title: 'Fake' } } }] }, now);
  assert.equal(item.discussion.external, undefined);
  assert.equal(item.discussion.text, 'Jakarta update');
});

test('keeps meaningful query parameters, facet links and multilingual commentary', () => {
  const posts = ['1', '2'].map((id) => ({
    ...post, uri: post.uri + id,
    record: { ...post.record, text: '🌏 Berita hari ini www.example.org/p…',
      facets: [{ features: [{ $type: 'app.bsky.richtext.facet#link', uri: 'https://example.org/p?id=' + id }] }] },
  }));
  const items = parsePosts({ posts }, now);
  assert.equal(items.length, 2);
  assert.equal(items[0].discussion.external?.url, 'https://example.org/p?id=1');
  assert.equal(items[0].discussion.text, '🌏 Berita hari ini');
  const card = { ...post, embed: { external: { uri: 'https://example.org', title: 'Laporan cuaca' } } };
  assert.equal(parsePosts({ posts: [card] }, now)[0].summary, 'Jakarta update');
});
