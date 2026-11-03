import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newestOutlets, pickOutlets, type CoveragePost } from './story-coverage.ts';

const post = (outlet: string, hoursAgo = 0, summary = ''): CoveragePost => ({
  outlet, link: `https://example.com/${outlet}/${hoursAgo}`, title: `${outlet} reports a port strike`, summary,
  date: new Date(Date.UTC(2026, 10, 3, 12) - hoursAgo * 3_600_000).toISOString(),
});

test('coverage keeps the newest article of each outlet without changing the input', () => {
  const old = post('A', 5);
  const newest = post('A', 1);
  const other = post('B', 2);
  const input = [old, other, newest];
  assert.deepEqual(newestOutlets(input), [newest, other]);
  assert.deepEqual(input, [old, other, newest]);
});

test('two-outlet and empty stories keep their available reports without duplicate slots', () => {
  const a = post('A');
  const b = post('B', 1);
  assert.deepEqual(pickOutlets([b, a, post('A', 2)], 3), [a, b]);
  assert.deepEqual(pickOutlets([], 3), []);
});

test('three comparison slots include different wording instead of only copied reports', () => {
  const reports = Array.from({ length: 7 }, (_, i) => ({
    ...post(`Copy ${i}`, i, 'Dock workers walked out at three terminals over automation plans. Ships are queuing outside the harbour.'),
    title: 'Dock workers walk out',
  }));
  const different = { ...post('Union voice', 20, 'Negotiators demanded guaranteed jobs, pensions protection and retraining funds before any robots arrive.'), title: 'Union leader answers critics' };
  const chosen = pickOutlets([...reports, different], 3);
  assert.equal(chosen.length, 3);
  assert.equal(new Set(chosen.map((p) => p.outlet)).size, 3);
  assert.ok(chosen.includes(different));
  assert.deepEqual(pickOutlets([...reports, different], 3), chosen, 'the same input produces the same slots');
});

test('comparison preserves empty descriptions, truncation, numbers, negation and literal markup', () => {
  const descriptions = ['', 'Officials report 40 ships. The union does not accept the deal…', 'Officials report 50 ships. <img src=x onerror=alert(1)>'];
  const reports = descriptions.map((summary, i) => post(`Outlet ${i}`, i, summary));
  const chosen = pickOutlets(reports, 3);
  assert.deepEqual(chosen.map((p) => p.summary), descriptions);
  chosen.forEach((p, i) => assert.strictEqual(p, reports[i]));
});
