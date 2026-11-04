import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildBriefingMessages, briefingText, handleBriefing, parseThemes, storedBriefing } from './briefing.ts';
import { sha256Hex } from './http.ts';
import { READS_KEY, type Env } from './ingest.ts';
import { fakeD1, skip } from './test-db.ts';
import type { Source } from '../../src/lib/feeds.ts';
import type { BriefingPost } from '../../src/lib/briefing.ts';

const ORIGIN = 'https://site.example';
const NOW = Date.UTC(2026, 10, 4, 12); // Wednesday 4 Nov 2026: the last whole week is 26 Oct to 1 Nov
const HOUR = 3_600_000;
const list: Source[] = [
  { name: 'Paper', siteUrl: 'https://p.example', feedUrl: 'https://p.example/f', kind: 'Research' },
  { name: 'Lab', siteUrl: 'https://l.example', feedUrl: 'https://l.example/f', kind: 'Research' },
  { name: 'Blog', siteUrl: 'https://b.example', feedUrl: 'https://b.example/f' },
];
const TITLES = [
  'Sparse attention speeds up long context models', 'Faster attention for very long inputs', 'Cheaper long context with sparse layers',
  'Robots learn tasks from a few videos', 'Video demonstrations teach robot arms', 'A benchmark for robot learning',
  'Tiny model matches larger ones', 'Distilled models close the gap',
];
const items = TITLES.map((title, i) => ({ source: i % 2 ? 'Lab' : 'Paper', title, link: `https://r.example/${i + 1}`, date: new Date(Date.UTC(2026, 9, 31) - i * HOUR).toISOString(), summary: 'Results on standard tasks.' }));
const GOOD = [
  'Long context | Several posts report faster attention for long inputs. | 1, 2, 3',
  'Robot learning | Posts describe robots learning tasks from video. | 4,5,6',
  'Small models | Distilled models are close to larger ones. | 7, 8',
].join('\n');

async function setup(reply: string | (() => string) = GOOD, readItems: object[] = items) {
  const { d1, db } = fakeD1();
  const kv = { get: async (k: string) => (k === READS_KEY ? JSON.stringify({ items: readItems, sources: [] }) : null) };
  const env = { DB: d1, FEEDS: kv, AI: {} as Ai, SUMMARY: 'on', SITE_URL: ORIGIN, GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 's' } as unknown as Env;
  async function user(id: string) {
    db.prepare('INSERT INTO users (id, google_sub, name, picture, created_at) VALUES (?, ?, ?, NULL, 0)').run(id, `sub-${id}`, id);
    db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, 0, ?)').run(await sha256Hex(`t-${id}`), id, NOW + 1e9);
    return `__Host-session=t-${id}`;
  }
  const calls = { ask: 0, prompt: '' };
  const deps = {
    ask: async (_e: unknown, _m: string, messages: { content: string }[]) => {
      calls.ask++;
      calls.prompt = messages[1]!.content;
      return typeof reply === 'function' ? reply() : reply;
    },
  };
  return { env, db, user, deps, calls };
}
const req = (method: string, cookie = '') => new Request(`${ORIGIN}/api/briefing`, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: method === 'POST' ? '{}' : undefined });
const run = (s: Awaited<ReturnType<typeof setup>>, method: string, cookie = '', at = NOW) => handleBriefing(req(method, cookie), s.env, list, s.deps as never, at);
const usage = (db: Awaited<ReturnType<typeof setup>>['db'], id: string) => (db.prepare('SELECT n FROM summary_usage WHERE user_id = ?').get(id) as { n: number } | undefined)?.n ?? 0;

const posts: BriefingPost[] = items.map((p, i) => ({ n: i + 1, source: p.source, title: p.title, link: p.link, summary: p.summary }));

test('the prompt numbers the posts and fences them', () => {
  const text = briefingText(posts);
  assert.match(text, /^1\. Paper: Sparse attention speeds up long context models\./);
  const messages = buildBriefingMessages(text);
  assert.match(messages[1]!.content, /^Posts:\n"""\n1\. /);
  assert.equal(briefingText([{ ...posts[0]!, title: 'a """ b' }]).includes('"""'), false);
});

test('parseThemes keeps grounded themes that cite real posts, and drops the rest', () => {
  assert.equal(parseThemes(GOOD, posts).length, 3);
  assert.deepEqual(parseThemes(GOOD, posts)[0]!.posts.map((p) => p.link), ['https://r.example/1', 'https://r.example/2', 'https://r.example/3']);
  const mixed = ['Ok | Several posts report faster attention for long inputs. | 1, 2', 'One post | Only one post is cited here, which is not a theme. | 3', 'Wrong number | Posts say attention is 40 times faster here. | 1, 2', 'Bad numbers | Posts describe robots learning tasks from video. | 90, 91', 'Two good | Distilled models are close to larger ones. | 7, 8'].join('\n');
  assert.deepEqual(parseThemes(mixed, posts).map((t) => t.name), ['Ok', 'Two good']);
  assert.deepEqual(parseThemes('Only | Several posts report faster attention for long inputs. | 1, 2', posts), [], 'one theme is not a briefing');
  assert.deepEqual(parseThemes('no bars here at all', posts), []);
});

test('reading needs no sign-in; before anyone writes it there are no themes', { skip }, async () => {
  const s = await setup();
  const body = (await (await run(s, 'GET')).json()) as { week: string; themes: unknown };
  assert.equal(body.week, '26 Oct – 1 Nov');
  assert.equal(body.themes, null);
});

test('writing needs sign-in and the briefing being on, and makes one model call', { skip }, async () => {
  const s = await setup();
  assert.equal((await run(s, 'POST')).status, 401);
  const off = await setup();
  off.env.SUMMARY = 'off';
  assert.equal((await run(off, 'POST', await off.user('u1'))).status, 503);
  assert.equal(s.calls.ask, 0);
});

test('the first signed-in write stores three themes; later writes and reads, by anyone, cost nothing', { skip }, async () => {
  const s = await setup();
  const a = await s.user('a');
  const b = await s.user('b');
  const made = (await (await run(s, 'POST', a)).json()) as { themes: { name: string }[] };
  assert.deepEqual(made.themes.map((t) => t.name), ['Long context', 'Robot learning', 'Small models']);
  assert.equal(s.calls.ask, 1);
  assert.equal(usage(s.db, 'a'), 1);
  assert.equal(usage(s.db, '*'), 1);
  assert.match(s.calls.prompt, /1\. Paper: Sparse attention/);
  const again = (await (await run(s, 'POST', b)).json()) as { themes: unknown[] };
  assert.equal(again.themes.length, 3);
  assert.equal(((await (await run(s, 'GET')).json()) as { themes: unknown[] }).themes.length, 3);
  assert.equal(s.calls.ask, 1, 'one model call for the week');
  assert.equal(usage(s.db, 'b'), 0);
  assert.equal((await storedBriefing(s.env.DB!, 'w-2026-10-26', s.env))?.length, 3);
});

test('a week with too few research posts is not written, and costs nothing', { skip }, async () => {
  const s = await setup(GOOD, items.slice(0, 4));
  const res = await run(s, 'POST', await s.user('a'));
  assert.equal(res.status, 422);
  assert.deepEqual(await res.json(), { error: 'few' });
  assert.equal(s.calls.ask, 0);
  assert.equal(usage(s.db, 'a'), 0);
});

test('a reply that does not check out is not stored, the week stays open, and the unit stays spent', { skip }, async () => {
  const s = await setup('this is not in the format');
  const a = await s.user('a');
  const res = await run(s, 'POST', a);
  assert.equal(res.status, 422);
  assert.deepEqual(await res.json(), { error: 'unreadable' });
  assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM briefings').get()!.n, 0);
  assert.equal(usage(s.db, 'a'), 1);
});

test('when the model does not answer, the unit is given back and the week stays open', { skip }, async () => {
  const s = await setup(() => { throw new Error('down'); });
  const originalError = console.error;
  console.error = () => undefined;
  try {
    const res = await run(s, 'POST', await s.user('a'));
    assert.equal(res.status, 502);
  } finally {
    console.error = originalError;
  }
  assert.equal(usage(s.db, 'a'), 0);
  assert.equal(usage(s.db, '*'), 0);
  assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM briefings').get()!.n, 0);
});

test('while another request is writing it, the answer is "making" and nothing is spent; a stale claim is taken over', { skip }, async () => {
  const s = await setup();
  const a = await s.user('a');
  s.db.prepare("INSERT INTO briefings (week_key, themes, model, created_at) VALUES ('w-2026-10-26', NULL, '@cf/meta/llama-3.2-3b-instruct|b1', ?)").run(NOW - 30_000);
  const making = (await (await run(s, 'POST', a)).json()) as { making: boolean };
  assert.equal(making.making, true);
  assert.equal(((await (await run(s, 'GET')).json()) as { making: boolean }).making, true);
  assert.equal(s.calls.ask, 0);
  assert.equal(usage(s.db, 'a'), 0);
  const later = NOW + 10 * 60_000;
  const made = (await (await run(s, 'POST', a, later)).json()) as { themes: unknown[] };
  assert.equal(made.themes.length, 3);
  assert.equal(s.calls.ask, 1);
});

test('the daily allowance stops it', { skip }, async () => {
  const s = await setup();
  s.env.SUMMARY_PER_USER_DAY = '1';
  const a = await s.user('a');
  s.db.exec("INSERT INTO summary_usage (day, user_id, n) VALUES ('2026-11-04', 'a', 1), ('2026-11-04', '*', 1)");
  const res = await run(s, 'POST', a);
  assert.equal(res.status, 429);
  assert.deepEqual(await res.json(), { error: 'limit' });
  assert.equal(s.calls.ask, 0);
});
