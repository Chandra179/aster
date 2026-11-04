import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coverageHasText, coverageSources, parseCoverageInsights } from './coverage-insights.ts';
import type { CoveragePost } from './story-coverage.ts';

const source = (outlet: string, summary: string): CoveragePost => ({
  outlet, summary, title: 'Dock workers strike over port automation plans', date: '2026-11-04T00:00:00Z', link: `https://example.com/${outlet}`,
});
const posts = [
  source('A', 'About 40 ships are waiting offshore after port workers stopped work.'),
  source('B', 'The union does not accept the deal and seeks retraining funds.'),
  source('C', 'Port officials estimate the shutdown costs local businesses £3 million daily.'),
];
const reply = (additions: unknown[], differences: unknown[], sameEvent = true) => JSON.stringify({ sameEvent, additions, differences });
const evidence = (source: number, focus = 'Impact', field = 'summary') => ({ source, focus, field });

test('coverage selects a stable reference plus bounded outlets without changing summary selection', () => {
  const many = Array.from({ length: 12 }, (_, i) => source(`Outlet ${i}`, `${posts[i % 3]!.summary} extra ${i}`));
  const chosen = coverageSources([...many].reverse(), many[4]!.link);
  assert.equal(chosen.length, 6);
  assert.equal(chosen[0]!.link, many[4]!.link);
  assert.equal(new Set(chosen.map((p) => p.outlet)).size, 6);
  assert.deepEqual(chosen, coverageSources(many, many[4]!.link));
  assert.deepEqual(coverageSources(posts, 'https://gone.example/'), []);
});

test('insights select whole existing fields and bounded focus labels; generated prose is never returned', () => {
  const parsed = parseCoverageInsights(reply([evidence(1, 'Response')], [evidence(0), evidence(2, 'Cost')]), posts);
  assert.deepEqual(parsed.additions, [evidence(1, 'Response')]);
  assert.deepEqual(parsed.differences, [evidence(0), evidence(2, 'Cost')]);
  const selected = posts[parsed.additions[0]!.source]![parsed.additions[0]!.field];
  assert.equal(selected, posts[1]!.summary, 'negation and qualifiers remain intact');
  const injected = parseCoverageInsights(reply([{ ...evidence(1, 'Response'), quote: 'Workers accept the deal', link: 'javascript:alert(1)' }], []), posts);
  assert.equal(JSON.stringify(injected).includes('Workers accept'), false);
  assert.equal(JSON.stringify(injected).includes('javascript'), false);
});

test('bad schema, invented sources/fields/labels and false contrasts fail closed', () => {
  for (const text of ['null', '{}', 'not JSON', '[]', 'x'.repeat(12001)]) {
    assert.equal(parseCoverageInsights(text, posts).reason, 'unavailable');
  }
  const bad = [evidence(-1), evidence(10), evidence(1.5), evidence(1, 'Left wing'), evidence(1, 'Cost', 'quote'), null];
  assert.deepEqual(parseCoverageInsights(reply(bad, bad), posts), { additions: [], differences: [], reason: 'similar' });
  assert.deepEqual(parseCoverageInsights(reply([], [evidence(0), evidence(1)]), posts).differences, []);
  assert.deepEqual(parseCoverageInsights(reply([], [evidence(1), evidence(1, 'Cost')]), posts).differences, []);
  assert.equal(parseCoverageInsights(reply([], [], false), posts).reason, 'unrelated');
});

test('copies and sparse text do not produce additions; the reference cannot recommend itself', () => {
  const copies = [posts[0]!, source('Copy', posts[0]!.summary)];
  assert.deepEqual(parseCoverageInsights(reply([evidence(0), evidence(1)], []), copies).additions, []);
  assert.equal(coverageHasText(posts), true);
  assert.equal(coverageHasText([source('A', ''), source('B', 'Short excerpt')]), false);
  assert.deepEqual(parseCoverageInsights(reply([evidence(1)], []), [posts[0]!, source('B', '')]).additions, []);
});

test('differences with identical evidence are suppressed even if the model assigns different labels', () => {
  const same = [posts[0]!, source('B', posts[0]!.summary)];
  assert.deepEqual(parseCoverageInsights(reply([], [evidence(0), evidence(1, 'Cost')]), same).differences, []);
});
