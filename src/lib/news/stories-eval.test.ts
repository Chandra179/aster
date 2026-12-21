import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeVector, encodeVector, findStories, NEWS_STORIES, type StoryResult, type TrendItem } from './stories.ts';

// Score whether the labelled posts ended up together or apart after grouping.
interface StoryCase {
  name: string;
  // true: these posts must be one story. false: they must not be.
  same: boolean;
  // A call that could go either way: it is reported, but left out of the score.
  ambiguous?: boolean;
  posts: { source: string; title: string; link: string }[];
}

interface CaseVerdict {
  name: string;
  same: boolean;
  ambiguous: boolean;
  // How many of the case's posts took part in the grouping (in the window, with a vector, in this lane).
  found: number;
  // The most of them that ended up in one story.
  together: number;
  // The sources of the posts that are not in that story, and whether each is in another story or in none.
  apart: { source: string; story: boolean }[];
  // Came out as labelled. null when fewer than two posts could be judged.
  ok: boolean | null;
}

function judgeCase(c: StoryCase, result: StoryResult): CaseVerdict {
  const at = new Map(result.posts.map((p, i) => [p.link, i] as const));
  const storyOf = new Map<number, number>();
  result.stories.forEach((s, k) => s.members.forEach((m) => storyOf.set(m, k)));
  const present = c.posts.filter((p) => at.has(p.link)).map((p) => ({ source: p.source, story: storyOf.get(at.get(p.link)!) }));
  const counts = new Map<number, number>();
  for (const p of present) if (p.story !== undefined) counts.set(p.story, (counts.get(p.story) ?? 0) + 1);
  let main: number | undefined;
  let together = 0;
  for (const [story, count] of counts) {
    if (count > together) {
      main = story;
      together = count;
    }
  }
  const found = present.length;
  return {
    name: c.name,
    same: c.same,
    ambiguous: c.ambiguous === true,
    found,
    together,
    apart: present.filter((p) => p.story !== main || main === undefined).map((p) => ({ source: p.source, story: p.story !== undefined })),
    // Posts that must be one story all share one; posts that must not be have no story with two of them.
    ok: found < 2 ? null : c.same ? together === found : together < 2,
  };
}

interface Score {
  // Cases that must be one story: how many came out whole, how many could be judged, and the average share of a case's posts
  // that sat together (a case split 4 + 1 is closer than one split 3 + 2).
  same: { whole: number; total: number; share: number };
  // Cases that must not be one story: how many were kept apart.
  diff: { apart: number; total: number };
  // Judgement calls, kept out of the numbers above: how many came out as labelled, of how many judged.
  ambiguous: { asLabelled: number; total: number };
}

function score(verdicts: CaseVerdict[]): Score {
  const judged = verdicts.filter((v) => v.ok !== null);
  const sure = judged.filter((v) => !v.ambiguous);
  const same = sure.filter((v) => v.same);
  const diff = sure.filter((v) => !v.same);
  const unsure = judged.filter((v) => v.ambiguous);
  return {
    same: { whole: same.filter((v) => v.ok).length, total: same.length, share: same.length ? same.reduce((t, v) => t + v.together / v.found, 0) / same.length : 0 },
    diff: { apart: diff.filter((v) => v.ok).length, total: diff.length },
    ambiguous: { asLabelled: unsure.filter((v) => v.ok).length, total: unsure.length },
  };
}

interface Shape {
  stories: number;
  // Posts that are in some story, and the most posts / outlets in one story. A setting that gathers everything into a few
  // huge stories shows here even when every labelled case passes.
  posts: number;
  biggestPosts: number;
  biggestOutlets: number;
}

function shape(result: StoryResult): Shape {
  const outlets = (members: number[]) => new Set(members.map((m) => result.posts[m]!.source)).size;
  return {
    stories: result.stories.length,
    posts: result.stories.reduce((t, s) => t + s.members.length, 0),
    biggestPosts: Math.max(0, ...result.stories.map((s) => s.members.length)),
    biggestOutlets: Math.max(0, ...result.stories.map((s) => outlets(s.members))),
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 9, 31, 12);
const DIM = 48;
const HOURS = 1 / 24;

function random(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32 - 0.5;
  };
}
const direction = (seed: number) => {
  const r = random(seed);
  return Array.from({ length: DIM }, () => r());
};
const COMMON = direction(1);
const topics = new Map<string, number[]>();
const topic = (name: string) => {
  if (!topics.has(name)) topics.set(name, direction(100 + topics.size));
  return topics.get(name)!;
};

let n = 0;
const vectors = new Map<string, Int8Array>();
function post(source: string, title: string, about: string | null, daysAgo = 1 / 24): TrendItem {
  const link = `https://${source.replaceAll(' ', '').toLowerCase()}.example/${n++}`;
  const own = direction(10_000 + n);
  const t = about ? topic(about) : direction(20_000 + n);
  vectors.set(link, decodeVector(encodeVector(COMMON.map((c, i) => 6 * c + 1.6 * t[i]! + 0.6 * own[i]!))));
  return { source, title, link, summary: '', date: new Date(NOW - daysAgo * DAY_MS).toISOString() };
}

const background = Array.from({ length: 60 }, (_, i) => post(`Outlet ${i % 9}`, `Unrelated item ${i}`, null, (1 + (i % 40)) * HOURS));
const court = [post('BBC News', 'Court ruling one', 'court', 3 * HOURS), post('CNBC', 'Court ruling two', 'court', 4 * HOURS), post('Sky News', 'Court ruling three', 'court', 5 * HOURS)];
const tariff = [post('The Guardian', 'Tariff talks one', 'tariff', 3 * HOURS), post('Al Jazeera', 'Tariff talks two', 'tariff', 4 * HOURS)];
const result = findStories([...court, ...tariff, ...background], vectors, NOW, NEWS_STORIES);

const mk = (name: string, same: boolean, posts: TrendItem[], ambiguous?: boolean): StoryCase => ({
  name,
  same,
  ...(ambiguous ? { ambiguous } : {}),
  posts: posts.map((p) => ({ source: p.source, title: p.title, link: p.link })),
});

test('posts of one story that came out as one story are whole', () => {
  const v = judgeCase(mk('court', true, court), result);
  assert.deepEqual([v.found, v.together, v.ok, v.apart.length], [3, 3, true, 0]);
});

test('a case that must be one story but is two reports who is apart', () => {
  const v = judgeCase(mk('wrongly one', true, [court[0]!, court[1]!, tariff[0]!]), result);
  assert.deepEqual([v.found, v.together, v.ok], [3, 2, false]);
  assert.deepEqual(v.apart, [{ source: 'The Guardian', story: true }]);
});

test('posts that are in no story are told apart from posts in another story', () => {
  const lone = post('Politico', 'Something nobody else wrote', null, 2 * HOURS);
  const r = findStories([...court, lone, ...background], vectors, NOW, NEWS_STORIES);
  const v = judgeCase(mk('court plus a lone post', true, [...court, lone]), r);
  assert.deepEqual([v.together, v.ok], [3, false]);
  assert.deepEqual(v.apart, [{ source: 'Politico', story: false }]);
});

test('posts that must not be one story are apart when no story holds two of them', () => {
  assert.equal(judgeCase(mk('court vs tariff', false, [court[0]!, tariff[0]!]), result).ok, true);
  const merged = judgeCase(mk('court vs court', false, [court[0]!, court[1]!]), result);
  assert.deepEqual([merged.together, merged.ok], [2, false]);
});

test('posts outside the window or without a vector are not counted, and fewer than two cannot be judged', () => {
  const old = post('Reuters', 'Old court ruling', 'court', 5);
  const noVector = { source: 'AP', title: 'No vector', link: 'https://ap.example/none' };
  const r = findStories([...court, old, ...background], vectors, NOW, NEWS_STORIES);
  const v = judgeCase({ name: 'court', same: true, posts: [...court, old, noVector].map((p) => ({ source: p.source, title: p.title, link: p.link })) }, r);
  assert.deepEqual([v.found, v.together, v.ok], [3, 3, true]);
  assert.equal(judgeCase(mk('one', true, [court[0]!, old]), r).ok, null);
  assert.equal(judgeCase(mk('none', false, []), r).ok, null);
});

test('the score leaves out judgement calls and cases that could not be judged', () => {
  const verdicts = [
    judgeCase(mk('whole', true, court), result),
    judgeCase(mk('split', true, [court[0]!, court[1]!, tariff[0]!]), result),
    judgeCase(mk('apart', false, [court[0]!, tariff[0]!]), result),
    judgeCase(mk('merged', false, [court[0]!, court[1]!]), result),
    judgeCase(mk('maybe', false, [court[0]!, court[1]!], true), result),
    judgeCase(mk('missing', true, []), result),
  ];
  const s = score(verdicts);
  assert.deepEqual(s.same, { whole: 1, total: 2, share: (1 + 2 / 3) / 2 });
  assert.deepEqual(s.diff, { apart: 1, total: 2 });
  assert.deepEqual(s.ambiguous, { asLabelled: 0, total: 1 });
});

test('the shape counts stories, their posts and the biggest one', () => {
  const s = shape(result);
  assert.ok(s.stories >= 2);
  assert.ok(s.posts >= 5);
  assert.equal(s.biggestPosts >= 3, true);
  assert.equal(s.biggestOutlets >= 3, true);
  assert.deepEqual(shape({ posts: [], zOf: () => 0, stories: [] }), { stories: 0, posts: 0, biggestPosts: 0, biggestOutlets: 0 });
});
