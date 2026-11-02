import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDigest, sameStory, titleWords } from './digest.ts';

const post = (source: string, title: string, date: string) => ({ source, title, link: `https://${source}.example/${encodeURIComponent(title)}`, date });

test('title words drop filler, short words and plural s', () => {
  assert.deepEqual([...titleWords('How the Databases of 2026 are Scaling')].sort(), ['2026', 'database', 'scaling'].sort());
  assert.deepEqual([...titleWords('C++ and Node.js')].sort(), ['c++', 'node.js']);
});

test('two titles are one story with three shared words or two that are nearly the whole title', () => {
  assert.equal(sameStory(3, 6, 8), true);
  assert.equal(sameStory(3, 8, 9), false);
  assert.equal(sameStory(2, 2, 5), true);
  assert.equal(sameStory(2, 4, 5), false);
  assert.equal(sameStory(1, 1, 1), false);
});

test('posts several blogs wrote about come first, ranked by how many blogs, with the newest as the lead', () => {
  const posts = [
    post('A', 'Postgres 18 released with faster vacuum', '2026-11-01T10:00:00Z'),
    post('B', 'Why Rust now ships in the kernel', '2026-11-01T11:00:00Z'),
    post('C', 'Postgres 18 vacuum gets faster in release', '2026-11-01T12:00:00Z'),
    post('D', 'Unrelated gardening note', '2026-11-01T13:00:00Z'),
    post('E', 'Faster vacuum arrives: Postgres 18 released', '2026-11-01T14:00:00Z'),
    post('F', 'Rust ships in the Linux kernel now why', '2026-11-01T15:00:00Z'),
  ];
  const digest = buildDigest(posts);
  assert.deepEqual(digest.map((e) => [e.lead.source, e.blogs]), [['E', 3], ['F', 2], ['D', 1]]);
  assert.deepEqual(digest[0]!.others.map((p) => p.source), ['C', 'A']);
});

test('posts of the same blog never make a story, a limit applies and nothing gives an empty list', () => {
  const same = [post('A', 'Postgres 18 released with faster vacuum', '2026-11-01T10:00:00Z'), post('A', 'Postgres 18 vacuum faster released', '2026-11-01T11:00:00Z')];
  assert.deepEqual(buildDigest(same).map((e) => e.blogs), [1, 1]);
  assert.equal(buildDigest(same, 1).length, 1);
  assert.deepEqual(buildDigest([]), []);
});

test('a post that overlaps two stories does not join them', () => {
  const posts = [
    post('A', 'Postgres vacuum tuning guide for large tables', '2026-11-01T10:00:00Z'),
    post('B', 'Kubernetes scheduler internals and pod placement explained', '2026-11-01T11:00:00Z'),
    post('C', 'Postgres vacuum tuning on Kubernetes pod placement', '2026-11-01T12:00:00Z'),
  ];
  const digest = buildDigest(posts);
  assert.equal(digest.length, 2, 'two stories, not one');
  assert.deepEqual(digest.map((e) => e.blogs).sort(), [1, 2]);
});
