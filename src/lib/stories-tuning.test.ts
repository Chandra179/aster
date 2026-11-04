import assert from 'node:assert/strict';
import test from 'node:test';
import { encodeVector } from './stories.ts';
import type { StoryCase } from './stories-eval.ts';
import { changedCases, countsOf, newestPost, parseSnapshot, runTuning } from './stories-tuning.ts';

const NOW = Date.UTC(2026, 9, 31, 12);
const HOUR = 3_600_000;

function random(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32 - 0.5;
  };
}
const direction = (seed: number) => {
  const r = random(seed);
  return Array.from({ length: 48 }, () => r());
};
const COMMON = direction(1);
const items: { source: string; title: string; link: string; date: string; lane?: string }[] = [];
const vectors: Record<string, string> = {};
let n = 0;
function post(source: string, title: string, about: number[] | null, hoursAgo: number, lane?: string) {
  const link = `https://${source.replaceAll(' ', '').toLowerCase()}.example/${n++}`;
  const own = direction(10_000 + n);
  const t = about ?? direction(20_000 + n);
  vectors[link] = encodeVector(COMMON.map((c, i) => 6 * c + 1.6 * t[i]! + 0.6 * own[i]!));
  items.push({ source, title, link, date: new Date(NOW - hoursAgo * HOUR).toISOString(), ...(lane ? { lane } : {}) });
  return { source, title, link };
}
for (let i = 0; i < 60; i++) post(`Outlet ${i % 9}`, `Unrelated item ${i}`, null, 1 + (i % 40));
const topic = direction(100);
const story = ['Alpha', 'Beta', 'Gamma'].map((s, i) => post(`${s} News`, 'Port strike halts ships', topic, 2 + i));
const wrong = [post('Delta News', 'Port strike halts ships', direction(101), 2), post('Epsilon News', 'Port strike halts ships', direction(102), 3)];

const cases: StoryCase[] = [
  { name: 'one story', same: true, posts: story },
  { name: 'two stories', same: false, posts: wrong },
  { name: 'not in the copy', same: true, posts: [{ source: 'X', title: 'x', link: 'https://gone.example/1' }, { source: 'Y', title: 'y', link: 'https://gone.example/2' }] },
];
const snap = parseSnapshot(JSON.stringify({ items }), JSON.stringify({ vectors }));

test('a copy is read from the two files, and a bad file says which one', () => {
  assert.equal(snap.items.length, items.length);
  assert.equal(snap.vectors.size, items.length);
  assert.throws(() => parseSnapshot('nope', '{}'), /news file is not JSON/);
  assert.throws(() => parseSnapshot('{}', '{}'), /no "items"/);
  assert.throws(() => parseSnapshot('{"items":[]}', '{"vectors":null}'), /no "vectors"/);
  assert.throws(() => parseSnapshot('{"items":[]}', 'x'), /vectors file is not JSON/);
  assert.equal(parseSnapshot('{"items":[{"link":1}]}', '{"vectors":{"a":1}}').items.length, 0, 'rows missing fields are dropped');
});

test('now can be taken from the newest post', () => {
  assert.equal(newestPost(snap), NOW - 1 * HOUR);
  assert.equal(newestPost({ items: [], vectors: new Map() }), null);
});

test('the cases are judged on the grouping, and a case with no posts in the copy is left out', () => {
  const run = runTuning(snap, cases, {}, NOW);
  assert.equal(run.verdicts[0]!.ok, true);
  assert.equal(run.verdicts[1]!.ok, true);
  assert.equal(run.verdicts[2], null);
  assert.deepEqual(countsOf(run.score), { right: 2, judged: 2, split: 0, joined: 0 });
  assert.ok(run.shape.stories >= 1 && run.posts === items.length);
});

test('a link strength nothing can reach splits the story, and the change is listed', () => {
  const live = runTuning(snap, cases, {}, NOW);
  const tuned = runTuning(snap, cases, { zLink: 50 }, NOW);
  assert.deepEqual(countsOf(tuned.score), { right: 1, judged: 2, split: 1, joined: 0 });
  const changes = changedCases(cases, live, tuned);
  assert.deepEqual(changes.map((c) => [c.name, c.before, c.after]), [['one story', true, false]]);
  assert.deepEqual(changedCases(cases, live, live), []);
});
