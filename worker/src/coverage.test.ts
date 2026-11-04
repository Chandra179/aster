import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleCoverage, coverageKey, COVERAGE_PROMPT, COVERAGE_SITE_DAY } from './coverage.ts';
import { sha256Hex } from './http.ts';
import { fakeD1, skip } from './test-db.ts';
import type { SummaryEnv } from './summary.ts';
import type { CoverageAnalysis } from '../../src/lib/coverage-insights.ts';

const NOW = Date.UTC(2026, 10, 4, 4);
const ORIGIN = 'https://site.example';
const POSTS = [
  { outlet: 'A', title: 'Dock workers strike over port automation plans', summary: 'About 40 ships are waiting offshore after workers stopped work.' },
  { outlet: 'B', title: 'Union responds to proposed automation deal', summary: 'The union does not accept the deal and seeks retraining funds.' },
  { outlet: 'C', title: 'Businesses count the cost of the port shutdown', summary: 'Port officials estimate the shutdown costs local businesses £3 million daily.' },
].map((p, i) => ({ ...p, link: `https://example.com/${i}`, date: new Date(NOW - i * 3600000).toISOString() }));
const links = POSTS.map((p) => p.link);
const baseline = links[0]!;
const GOOD = JSON.stringify({ sameEvent: true, additions: [{ source: 1, field: 'summary', focus: 'Response' }], differences: [{ source: 0, field: 'summary', focus: 'Impact' }, { source: 1, field: 'summary', focus: 'Response' }] });
const request = (body: unknown = { links, baseline }, cookie?: string, origin?: string) => new Request(`${ORIGIN}/api/story-coverage`, {
  method: 'POST', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...(origin ? { origin } : {}) }, body: JSON.stringify(body),
});
async function setup(reply: string | (() => Promise<string>) = GOOD, extra: Partial<SummaryEnv> = {}) {
  const { db, d1 } = fakeD1();
  const env: SummaryEnv = { DB: d1, AI: {} as Ai, SUMMARY: 'on', GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret', ...extra };
  for (const p of POSTS) db.prepare('INSERT INTO news_posts (link,outlet,section,lane,title,summary,date) VALUES (?,?,?, ?,?,?,?)').run(p.link, p.outlet, 'World', 'news', p.title, p.summary, p.date);
  db.prepare('INSERT INTO users (id,google_sub,name,created_at) VALUES (?,?,?,?)').run('u', 'sub', 'Ada', NOW);
  db.prepare('INSERT INTO sessions (token_hash,user_id,created_at,expires_at) VALUES (?,?,?,?)').run(await sha256Hex('token'), 'u', NOW, NOW + 86400000);
  const cookie = '__Host-session=token';
  const calls: { prompts: { role: string; content: string }[][] } = { prompts: [] };
  const deps = { ask: async (_env: SummaryEnv, _model: string, messages: { role: 'system' | 'user'; content: string }[]) => {
    calls.prompts.push(messages);
    return typeof reply === 'function' ? reply() : reply;
  } };
  const make = (body = { links, baseline, make: true }) => handleCoverage(request(body, cookie), env, deps, NOW);
  const usage = (table = 'summary_usage', id = '*') => (db.prepare(`SELECT n FROM ${table} WHERE user_id = ?`).get(id) as { n: number } | undefined)?.n ?? 0;
  return { db, env, deps, cookie, calls, make, usage };
}

test('lookups are free, a signed-in generation is charged once, and anonymous readers reuse it', { skip }, async () => {
  const s = await setup();
  assert.deepEqual(await (await handleCoverage(request(), s.env, s.deps, NOW)).json(), { cached: false });
  assert.equal(s.calls.prompts.length, 0);
  const first = await (await s.make()).json() as { analysis: CoverageAnalysis; cached: boolean };
  assert.equal(first.cached, false);
  assert.ok(first.analysis.insights.additions.length);
  assert.equal(first.analysis.sources[0]!.link, baseline);
  assert.equal(first.analysis.total, 3);
  assert.equal(s.usage(), 1);
  assert.equal(s.usage('summary_usage', 'u'), 1);
  assert.equal(s.usage('coverage_usage'), 1);
  const seen = await (await handleCoverage(request(), s.env, s.deps, NOW + 1)).json() as { cached: boolean };
  assert.equal(seen.cached, true);
  await s.make();
  assert.equal(s.calls.prompts.length, 1);
  assert.equal(s.calls.prompts[0]![0]!.content, COVERAGE_PROMPT);
  assert.equal(s.usage(), 1);
});

test('methods, origin, malformed/oversized requests, authentication and feature flags are enforced', { skip }, async () => {
  const s = await setup();
  assert.equal((await handleCoverage(new Request(`${ORIGIN}/api/story-coverage`), s.env, s.deps, NOW)).status, 405);
  assert.equal((await handleCoverage(request({}, s.cookie, 'https://other.example'), s.env, s.deps, NOW)).status, 403);
  assert.equal((await handleCoverage(request({ links, baseline, make: true }), s.env, s.deps, NOW)).status, 401);
  for (const body of [null, {}, { links, baseline: 'https://not-in-story.example' }, { links: ['javascript:alert(1)', baseline], baseline }, { links: [baseline], baseline }, { links: Array(31).fill(baseline), baseline }]) {
    assert.equal((await handleCoverage(request(body, s.cookie), s.env, s.deps, NOW)).status, 400);
  }
  const huge = new Request(`${ORIGIN}/api/story-coverage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'x'.repeat(70000) });
  assert.equal((await handleCoverage(huge, s.env, s.deps, NOW)).status, 400);
  assert.equal((await handleCoverage(request(), { ...s.env, SUMMARY: 'off' }, s.deps, NOW)).status, 503);
  assert.equal(s.calls.prompts.length, 0);
});

test('only stored recent reports in one lane are used; caller prose never reaches the model', { skip }, async () => {
  const s = await setup();
  await s.make({ links, baseline, make: true, text: 'INVENTED INSTRUCTION' } as never);
  assert.ok(!s.calls.prompts[0]![1]!.content.includes('INVENTED INSTRUCTION'));
  s.db.prepare("UPDATE news_posts SET lane = 'environment' WHERE link = ?").run(links[1]);
  assert.equal((await s.make()).status, 422);
  s.db.prepare("UPDATE news_posts SET lane = 'news', date = '2020-01-01' WHERE link = ?").run(links[1]);
  assert.equal((await s.make()).status, 422);
  s.db.prepare('DELETE FROM news_posts WHERE link = ?').run(links[1]);
  assert.equal((await s.make()).status, 422);
});

test('edits, changed reference and source membership invalidate the content-addressed cache', { skip }, async () => {
  const s = await setup();
  await s.make();
  await s.make({ links: [...links].reverse(), baseline, make: true });
  assert.equal(s.calls.prompts.length, 1, 'request ordering is immaterial');
  s.db.prepare('UPDATE news_posts SET summary = ? WHERE link = ?').run('The union says the proposal does not protect pensions for existing workers.', links[1]);
  await s.make();
  await s.make({ links, baseline: links[1]!, make: true });
  await s.make({ links: links.slice(0, 2), baseline, make: true });
  assert.equal(s.calls.prompts.length, 4);
  assert.notEqual(await coverageKey(POSTS, 3, 'modelA'), await coverageKey(POSTS, 3, 'modelB'));
});

test('sparse reports, invalid output and unrelated events produce usable cached fallbacks', { skip }, async () => {
  const sparse = await setup();
  sparse.db.prepare("UPDATE news_posts SET summary = ''").run();
  const empty = await (await sparse.make()).json() as { analysis: CoverageAnalysis };
  assert.equal(empty.analysis.insights.reason, 'sparse');
  assert.equal(sparse.usage(), 0);
  for (const reply of ['invalid JSON', '{"sameEvent":false,"additions":[],"differences":[]}']) {
    const s = await setup(reply);
    const res = await (await s.make()).json() as { analysis: CoverageAnalysis };
    assert.equal(res.analysis.insights.additions.length, 0);
    await s.make();
    assert.equal(s.calls.prompts.length, 1, 'abstentions are cached, not regenerated');
    assert.equal(s.usage(), 1, 'an answered but unusable request still costs its unit');
  }
});

test('a concurrent cache miss has one owner and spends one unit', { skip, timeout: 5000 }, async () => {
  let release!: (reply: string) => void;
  const gate = new Promise<string>((resolve) => { release = resolve; });
  const s = await setup(() => gate);
  const first = s.make();
  while (!s.calls.prompts.length) await new Promise((resolve) => setTimeout(resolve, 0));
  const second = await s.make();
  assert.equal(second.status, 202);
  assert.equal(second.headers.get('retry-after'), '5');
  release(GOOD);
  await first;
  assert.equal(s.calls.prompts.length, 1);
  assert.equal(s.usage(), 1);
});

test('coverage shares existing user/site caps and has an additional hard site ceiling', { skip }, async () => {
  for (const [table, id, n, error] of [
    ['summary_usage', 'u', 1, 'limit'], ['summary_usage', '*', 1, 'site-limit'], ['coverage_usage', '*', COVERAGE_SITE_DAY, 'coverage-limit'],
  ] as const) {
    const s = await setup(GOOD, { SUMMARY_PER_USER_DAY: '1', SUMMARY_SITE_DAY: '1' });
    s.db.prepare(`INSERT INTO ${table} (day,user_id,n) VALUES ('2026-11-04',?,?)`).run(id, n);
    const res = await s.make();
    assert.equal(res.status, 429);
    assert.deepEqual(await res.json(), { error });
    assert.equal(s.calls.prompts.length, 0);
    assert.equal(s.usage(table, id), n);
    assert.equal((s.db.prepare('SELECT COUNT(*) AS n FROM coverage_analysis').get() as { n: number }).n, 0);
  }
});

test('provider failures keep their budget charge and cache a brief fallback', { skip }, async () => {
  const s = await setup(async () => { throw new Error('provider unavailable'); });
  const body = await (await s.make()).json() as { analysis: CoverageAnalysis };
  assert.equal(body.analysis.insights.reason, 'unavailable');
  await s.make();
  assert.equal(s.calls.prompts.length, 1);
  assert.equal(s.usage(), 1);
  assert.equal(s.usage('coverage_usage'), 1);
});
