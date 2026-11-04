// Browser smoke test for the page script in src/pages/index.astro, which the unit tests cannot reach (it is only type-checked).
//
// It serves the built site (dist/) from a small local server, answers the Worker's routes (/reads.json, /api/me, /api/news,
// /api/summary ...) with fixed data, and drives the page in headless Chromium. Every test also fails on a script error, a
// console error or a Content-Security-Policy violation, so a build that breaks the page or its CSP is caught here.
//
//   npm run build && npm run test:page          (DIST_DIR=/some/other/dist to test another build)
//
// Playwright is not a dependency of the project (its browsers are large). The test uses the copy that is installed on the
// machine and skips itself when there is none; set REQUIRE_BROWSER=1 to fail instead (CI).
// BROWSER_EXECUTABLE_PATH optionally selects an existing Chromium executable instead of Playwright's bundled browser.

import assert from 'node:assert/strict';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { extname, join, normalize, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { encodeVector } from '../src/lib/stories.ts';

const DIST = resolve(process.env.DIST_DIR ?? 'dist');
const HOUR = 3_600_000;

// ---- fixtures ----------------------------------------------------------------------------------------------------------

interface Post { source: string; title: string; link: string; date: string; summary: string; categories?: string[]; section?: string; lane?: string }

// Topics need 10 posts to get a chip (MIN_TOPIC_POSTS), and a page is 20 posts, so: 12 + 12 posts, 20 of them on the first page.
const BLOG_SOURCES: [string, string][] = [['OpenAI', 'AI and ML'], ['Hugging Face', 'AI and ML'], ['Netflix', 'Infrastructure'], ['Cloudflare', 'Infrastructure']];

// Links go to the sites the Worker may fetch (src/lib/summary-hosts.ts), or the page shows no Summarise button for them.
const BLOG_HOSTS: Record<string, string> = { OpenAI: 'https://openai.com/news', 'Hugging Face': 'https://huggingface.co/blog', Netflix: 'https://netflixtechblog.com', Cloudflare: 'https://blog.cloudflare.com' };

function blogPosts(now: number): Post[] {
  const posts: Post[] = [];
  BLOG_SOURCES.forEach(([source, category], s) => {
    for (let n = 0; n < 6; n++) {
      posts.push({
        source,
        title: `${source} post ${n + 1}`,
        link: `${BLOG_HOSTS[source]}/${source.replace(/\W/g, '').toLowerCase()}/${n + 1}`,
        date: new Date(now - (n * 4 + s) * HOUR).toISOString(),
        summary: `About ${category.toLowerCase()} number ${n + 1}.`,
        categories: [category],
      });
    }
  });
  posts[3]!.title = 'Quokka scheduling at OpenAI';
  return posts.sort((a, b) => (a.date < b.date ? 1 : -1));
}

function newsPosts(now: number): Post[] {
  const rows: [string, string][] = [['BBC News', 'World'], ['The Guardian', 'World'], ['BBC News', 'Economy'], ['The Guardian', 'Economy']];
  return rows.map<Post>(([source, section], i) => ({
    source,
    section,
    title: `${section} headline ${i + 1}`,
    link: `https://news.example.com/${i + 1}`,
    date: new Date(now - i * HOUR).toISOString(),
    summary: '',
  })).concat(
    [['Mongabay', 'Wildfire'], ['Carbon Brief', 'Wildfire'], ['Climate Home News', 'Coal and wildfire']].map(([source, subject], i) => ({
      source,
      section: 'Global',
      lane: 'environment',
      title: `${subject} climate headline ${i + 1}`,
      link: `https://climate.example.com/${i + 1}`,
      date: new Date(now - i * HOUR).toISOString(),
      summary: '',
    })),
  ).concat([
    // A broad feed (topicalOnly): a post no Environment word list matches is left out of the view.
    { source: 'BBC Science & Environment', section: 'Global', lane: 'environment', title: 'Slovenian space scientist honoured', link: 'https://climate.example.com/offtopic', date: new Date(now).toISOString(), summary: 'Two men have had asteroids named in their honour.' } as Post,
  ]);
}

// News posts for the story tests: 14 other outlets, so the pair of outlets that share a vector stands out from the rest (a
// story needs the pair to be several standard deviations above the average pair, which 4 posts cannot show).
function fillerNews(now: number): Post[] {
  return Array.from({ length: 14 }, (_, i) => ({
    source: `Filler ${i + 1}`,
    section: 'World',
    title: `Filler headline ${i + 1}`,
    link: `https://filler.example/${i + 1}`,
    date: new Date(now - (i + 4) * HOUR).toISOString(),
    summary: '',
  }));
}

// BBC News and The Guardian's first posts have the same vector (one story); every other post has its own.
function storyVectors(now: number): Record<string, string> {
  let seed = 7;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32 - 0.5;
  };
  const own = () => Array.from({ length: 16 }, random);
  const shared = own();
  const vectors: Record<string, string> = {};
  for (const p of [...newsPosts(now), ...fillerNews(now)]) vectors[p.link] = encodeVector(p.link.endsWith('news.example.com/1') || p.link.endsWith('news.example.com/2') ? shared : own());
  return vectors;
}

// A larger story for outlet swapping, plus two-outlet stories in the other lanes. Every lane has unrelated posts so its
// same-story vectors stand out from the background; the text is deliberately literal, including negation and markup.
function coveragePosts(now: number): Post[] {
  const article = (source: string, lane: string, n: number, summary: string): Post => ({
    source, lane, section: lane === 'news' ? 'World' : 'Global',
    title: lane === 'news' ? `Port strike report ${n}: workers do not accept the proposed automation deal` : lane === 'environment' ? 'Wildfire closes forest roads' : 'New battery design powers a prototype vehicle',
    link: `https://coverage.example/${lane}/${n}`, date: new Date(now - n * HOUR).toISOString(), summary,
  });
  const reports = [
    article('BBC News', 'news', 1, 'Officials report 40 ships. The union does not accept the deal…'),
    article('The Guardian', 'news', 2, 'Officials report 50 ships. <img src=x onerror=alert(1)>'),
    article('CNBC', 'news', 3, ''),
    article('Al Jazeera', 'news', 4, 'Dock workers seek pensions protection and retraining funds before automation arrives.'),
    article('BBC News', 'news', 5, 'This is the older report and must not replace the latest article.'),
    article('Mongabay', 'environment', 1, 'Wildfire has closed roads through the forest.'),
    article('Carbon Brief', 'environment', 2, 'Firefighters say the wildfire has not reached nearby homes.'),
    article('New Atlas', 'invention', 1, 'The battery prototype powers a vehicle for 40 minutes.'),
    article('Interesting Engineering', 'invention', 2, 'The prototype battery is not yet available for sale.'),
  ];
  const background = [...fillerNews(now), ...fillerNews(now).map((p) => ({ ...p, source: `${p.source} extra`, link: `${p.link}/extra` }))];
  return reports.concat(['news', 'environment', 'invention'].flatMap((lane) => background.map((p) => ({
    ...p, lane, section: lane === 'news' ? 'World' : 'Global', title: `Unrelated ${lane} climate research ${p.title}`, link: `${p.link}/${lane}`,
  }))));
}

function coverageVectors(now: number): Record<string, string> {
  let seed = 17;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32 - 0.5);
  const own = () => Array.from({ length: 48 }, random);
  const shared = Object.fromEntries(['news', 'environment', 'invention'].map((lane) => [lane, own()]));
  return Object.fromEntries(coveragePosts(now).map((p) => [p.link, encodeVector(p.link.startsWith('https://coverage.example/') ? shared[p.lane!]! : own())]));
}

// ---- the local site ----------------------------------------------------------------------------------------------------

interface Behaviour {
  signedIn: boolean;
  // The blogs the server says the signed-in visitor muted, and the bodies posted to /api/state.
  serverMuted: string[];
  stateBodies: string[];
  readsStatus: number;
  summaryRequests: string[];
  summaryReply: { status: number; body: unknown };
  // The story tests: more news posts with vectors, what /api/story-summary answers to a look and to a press, and what it was asked.
  stories: boolean;
  coverage: boolean;
  coverageRequests: string[];
  coverageLookup: { status: number; body: unknown };
  coverageMake: { status: number; body: unknown } | null;
  storyRequests: string[];
  storyLookup: { status: number; body: unknown };
  storyMake: { status: number; body: unknown };
}

const STORY_MADE = { bullets: ['Story point one', 'Story point two', 'Story point three'], outlets: ['BBC News', 'The Guardian'], madeAt: Date.now(), cached: false };
const defaults = (): Behaviour => ({
  signedIn: false,
  serverMuted: [],
  stateBodies: [],
  readsStatus: 200,
  summaryRequests: [],
  summaryReply: { status: 200, body: { bullets: ['First point', 'Second point'], cached: false } },
  stories: false,
  coverage: false,
  coverageRequests: [],
  coverageLookup: { status: 200, body: { cached: false } },
  coverageMake: null,
  storyRequests: [],
  storyLookup: { status: 200, body: { cached: false } },
  storyMake: { status: 200, body: STORY_MADE },
});

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.json': 'application/json', '.webp': 'image/webp', '.ico': 'image/x-icon', '.txt': 'text/plain',
};

function startSite(behaviour: Behaviour): Promise<Server> {
  const reply = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  const readBody = async (req: IncomingMessage) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks).toString('utf8');
  };
  const server = createServer(async (req, res) => {
    const now = Date.now();
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;
    const blogs = blogPosts(now);
    const sources = BLOG_SOURCES.map(([source]) => ({ source, ok: source !== 'Netflix', ...(source === 'Netflix' ? { error: 'HTTP 500' } : {}), count: blogs.filter((p) => p.source === source).length }));
    if (path === '/reads.json' || path === '/reads-head.json') {
      if (behaviour.readsStatus !== 200) return reply(res, behaviour.readsStatus, { error: 'down' });
      return reply(res, 200, { items: path === '/reads.json' ? blogs : blogs.slice(0, 6), sources });
    }
    if (path === '/api/me') {
      const user = behaviour.signedIn ? { id: 'u1', name: 'Ada', picture: null } : null;
      return reply(res, 200, { authEnabled: true, user, ...(user ? { state: { read: {}, saved: {}, muted: behaviour.serverMuted } } : {}) });
    }
    if (path === '/api/state') {
      if (req.method === 'POST') behaviour.stateBodies.push(await readBody(req));
      return reply(res, 200, req.method === 'POST' ? { ok: true } : { read: {}, saved: {}, muted: behaviour.serverMuted });
    }
    if (path === '/api/feeds') return reply(res, behaviour.signedIn ? 200 : 401, behaviour.signedIn ? { feeds: [], items: [] } : { error: 'Sign in first' });
    if (path === '/api/news-status') return reply(res, 200, { on: true });
    if (path === '/api/news') return reply(res, 200, { items: behaviour.coverage ? coveragePosts(now) : behaviour.stories ? [...newsPosts(now), ...fillerNews(now)] : newsPosts(now), feeds: [] });
    if (path === '/api/news-vectors') return reply(res, 200, { vectors: behaviour.coverage ? coverageVectors(now) : behaviour.stories ? storyVectors(now) : {} });
    if (path === '/api/story-coverage' && req.method === 'POST') {
      const text = await readBody(req);
      behaviour.coverageRequests.push(text);
      const body = JSON.parse(text) as { links: string[]; baseline: string; make: boolean };
      if (!body.make) return reply(res, behaviour.coverageLookup.status, behaviour.coverageLookup.body);
      if (behaviour.coverageMake) return reply(res, behaviour.coverageMake.status, behaviour.coverageMake.body);
      const posts = coveragePosts(now);
      const sources = [body.baseline, ...body.links.filter((l) => l !== body.baseline)].map((link) => {
        const p = posts.find((p) => p.link === link)!;
        return { link, outlet: p.source, title: p.title, summary: p.summary, date: p.date };
      });
      return reply(res, 200, { analysis: { sources, total: sources.length, madeAt: now, insights: {
        additions: [{ source: 1, field: 'summary', focus: 'Response' }],
        differences: [{ source: 0, field: 'summary', focus: 'Impact' }, { source: 1, field: 'summary', focus: 'Attributed claim' }],
      } }, cached: false });
    }
    if (path === '/api/story-summary' && req.method === 'POST') {
      const body = await readBody(req);
      behaviour.storyRequests.push(body);
      const answer = (JSON.parse(body) as { make?: boolean }).make ? behaviour.storyMake : behaviour.storyLookup;
      return reply(res, answer.status, answer.body);
    }
    if (path === '/api/summary' && req.method === 'POST') {
      behaviour.summaryRequests.push(await readBody(req));
      return reply(res, behaviour.summaryReply.status, behaviour.summaryReply.body);
    }
    // Anything else is the built site.
    const file = normalize(join(DIST, path === '/' ? 'index.html' : path));
    if (!file.startsWith(DIST) || !existsSync(file) || !statSync(file).isFile()) return reply(res, 404, { error: 'not found' });
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
    createReadStream(file).pipe(res);
  });
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done(server)));
}

// ---- the browser -------------------------------------------------------------------------------------------------------

function findPlaywright(): any {
  try {
    return createRequire(import.meta.url)('playwright');
  } catch {
    return null;
  }
}

const playwright = findPlaywright();
if (!playwright && process.env.REQUIRE_BROWSER) throw new Error('REQUIRE_BROWSER is set but Playwright is not installed');
const skip = !existsSync(join(DIST, 'index.html')) ? 'dist/ is missing: run npm run build first' : !playwright ? 'Playwright is not installed' : false;

describe('page script', { skip }, () => {
  const behaviour: Behaviour = defaults();
  let server: Server;
  let base: string;
  let browser: any;

  before(async () => {
    server = await startSite(behaviour);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    browser = await playwright.chromium.launch({ args: ['--no-sandbox'], ...(process.env.BROWSER_EXECUTABLE_PATH ? { executablePath: process.env.BROWSER_EXECUTABLE_PATH } : {}) });
  });
  after(async () => {
    await browser?.close();
    server?.close();
  });

  // A fresh page (own storage) on the site as `overrides` make it, that records everything that went wrong in it. `ignore`
  // lists the console errors that are expected (the browser logs every 4xx/5xx answer the test causes on purpose).
  async function open(path: string, overrides: Partial<Behaviour> = {}, ignore: RegExp[] = []) {
    Object.assign(behaviour, defaults(), overrides);
    const context = await browser.newContext({ viewport: { width: 1000, height: 900 } });
    const page = await context.newPage();
    const problems: string[] = [];
    const note = (what: string) => {
      if (!ignore.some((re) => re.test(what))) problems.push(what);
    };
    page.on('pageerror', (err: Error) => note(`script error: ${err.message}`));
    page.on('console', (msg: any) => msg.type() === 'error' && note(`console error: ${msg.text()}`));
    await page.goto(base + path);
    return { page, context, problems };
  }

  const rows = (page: any) => page.locator('#reads-list > li[data-link]');
  const sourcesOf = async (page: any): Promise<string[]> => [...new Set<string>(await rows(page).evaluateAll((lis: HTMLElement[]) => lis.map((li) => li.querySelector('h3 a')!.textContent!)))];
  const waitForRows = (page: any, count: number) => page.waitForFunction((n: number) => document.querySelectorAll('#reads-list > li[data-link]').length === n, count);
  const pressed = (page: any, selector: string) => page.locator(selector).first().getAttribute('aria-pressed');

  it('draws the first page of posts and the topic chips without errors', async () => {
    const { page, context, problems } = await open('/');
    await waitForRows(page, 20);
    // The full list replaces the short list the page first drew.
    await page.waitForFunction(() => document.querySelector('#load-more') && !(document.querySelector('#more-posts') as HTMLElement).hidden);
    const chips = await page.locator('#category-chips button:visible').allTextContents();
    assert.deepEqual(chips.map((c: string) => c.trim()), ['Tech', 'News', 'Environment', 'Invention', 'AI and ML', 'Infrastructure']);
    assert.equal(await pressed(page, '#category-chips button'), 'true', 'Tech is pressed while no topic is chosen');
    assert.equal(await page.locator('#reads-status').innerText(), '');
    await page.click('#load-more');
    await waitForRows(page, 24);
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('a topic chip narrows the list and Tech brings everything back', async () => {
    const { page, context, problems } = await open('/');
    await waitForRows(page, 20);
    await page.click('button[data-category="AI and ML"]');
    await waitForRows(page, 12);
    assert.deepEqual((await sourcesOf(page)).every((t) => /OpenAI|Hugging Face|Quokka/.test(t)), true);
    assert.equal(await pressed(page, 'button[data-category="AI and ML"]'), 'true');
    assert.equal(await pressed(page, '#category-chips button'), 'false');
    assert.match(page.url(), /category=AI/);
    assert.equal(await page.locator('#rss-link').getAttribute('href'), '/reads/topic/ai-and-ml.xml', 'the menu offers the topic\'s own feed');
    await page.click('#category-chips button:has-text("Tech")');
    await waitForRows(page, 20);
    assert.equal(await pressed(page, '#category-chips button'), 'true');
    assert.equal(await page.locator('#rss-link').getAttribute('href'), '/reads.xml');
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('a link with a topic in it opens on that topic', async () => {
    const { page, context, problems } = await open('/?category=Infrastructure');
    await waitForRows(page, 12);
    assert.equal(await pressed(page, 'button[data-category="Infrastructure"]'), 'true');
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('search finds a post and clearing it restores the list', async () => {
    const { page, context, problems } = await open('/');
    await waitForRows(page, 20);
    await page.fill('#search', 'quokka');
    await waitForRows(page, 1);
    assert.match(await rows(page).first().innerText(), /Quokka scheduling/);
    await page.click('#search-clear');
    await waitForRows(page, 20);
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('saved and read posts are kept across a reload', async () => {
    const { page, context, problems } = await open('/');
    await waitForRows(page, 20);
    await rows(page).first().locator('[data-save]').click();
    await rows(page).nth(1).locator('[data-toggle]').click();
    assert.equal(await page.locator('#saved-count').innerText(), '1');
    assert.equal(await rows(page).nth(1).locator('[data-toggle]').getAttribute('aria-pressed'), 'true');
    await page.reload();
    await waitForRows(page, 20);
    assert.equal(await page.locator('#saved-count').innerText(), '1');
    assert.equal(await rows(page).nth(1).locator('[data-toggle]').getAttribute('aria-pressed'), 'true');
    await page.click('#tab-saved');
    await waitForRows(page, 1);
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('the News chip shows the news posts, sections narrow them, and they are not in All', async () => {
    const { page, context, problems } = await open('/');
    await waitForRows(page, 20);
    assert.equal((await page.locator('#reads-list').innerText()).includes('headline'), false, 'news is not in All');
    await page.click('button[data-news]');
    await waitForRows(page, 4);
    assert.equal(await pressed(page, 'button[data-news]'), 'true');
    // (No vectors in this fixture, so the bar has no stories and no height: check the attribute, not the layout.)
    assert.equal(await page.locator('#news-bar').evaluate((bar: HTMLElement) => bar.hidden), false);
    await page.click('button[data-section="World"]');
    await waitForRows(page, 2);
    await page.click('button[data-news]');
    await waitForRows(page, 20);
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('the Environment chip lists only environment posts, has topic chips, and the News view does not show them', async () => {
    const { page, context, problems } = await open('/');
    await waitForRows(page, 20);
    await page.click('button[data-lane="environment"]');
    await waitForRows(page, 3);
    assert.equal(await pressed(page, 'button[data-lane="environment"]'), 'true');
    assert.equal(await pressed(page, 'button[data-news]'), 'false');
    assert.equal((await page.locator('#reads-list').innerText()).includes('World headline'), false, 'no news in Environment');
    // Environment is global only: the news sections are hidden and it has topic chips instead of regions.
    assert.equal(await page.locator('button[data-section="World"]').isHidden(), true);
    // Its chips are the topics the posts are about, worked out in the page: Climate and weather and Energy and policy. The third post is
    // about both, so it sits under both chips.
    assert.equal(await page.locator('button[data-section-lane="environment"]:visible').count(), 2);
    assert.equal(await page.locator('button[data-section="Climate and weather"]').isVisible(), true);
    assert.equal((await page.locator('#reads-list').innerText()).includes('Slovenian space scientist'), false, 'a broad feed\'s off-topic post is left out');
    await page.click('button[data-section="Climate and weather"]');
    await waitForRows(page, 3);
    await page.click('button[data-section="Energy and policy"]');
    await waitForRows(page, 1);
    // Switching to News with one press, no environment post in it.
    await page.click('button[data-news]');
    await waitForRows(page, 4);
    assert.equal((await page.locator('#reads-list').innerText()).includes('climate headline'), false, 'no environment in News');
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('an unavailable source is noted in the menu, and the Sources sheet opens on its group with the reason and the age of the other posts', async () => {
    const { page, context, problems } = await open('/');
    await waitForRows(page, 20);
    assert.equal(await page.locator('#sources-alert').count(), 0, 'no banner under the tabs');
    await page.click('#more');
    assert.match(await page.locator('#open-sources').innerText(), /Sources\s+1 unavailable/);
    await page.click('#open-sources');
    assert.equal(await page.locator('#sources-sheet').evaluate((d: HTMLDialogElement) => d.open), true);
    const segs = await page.locator('#sources-seg button').allInnerTexts();
    assert.deepEqual(segs.map((g: string) => g.replace(/\d+$/, '').trim()), ['Tech', 'News', 'Environment', 'Invention']);
    assert.equal(await pressed(page, '#sources-seg button:first-child'), 'true', 'opens on the group with the problem');
    const first = await page.locator('#sources-list li').first().innerText();
    assert.match(first, /Netflix[\s\S]*HTTP 500[\s\S]*Unavailable/, 'the unavailable one is first, with its reason');
    assert.match(await page.locator('#sources-list').innerText(), /OpenAI[\s\S]*ago/);
    await page.click('#sources-seg button:nth-child(2)');
    assert.match(await page.locator('#sources-list').innerText(), /BBC News/);
    await page.click('#sources-close');
    assert.equal(await page.locator('#sources-sheet').evaluate((d: HTMLDialogElement) => d.open), false);
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('a muted source leaves the Tech list and stays muted after a reload, and Unmute brings it back', async () => {
    const { page, context, problems } = await open('/');
    await waitForRows(page, 20);
    assert.ok((await sourcesOf(page)).some((t) => /OpenAI/.test(t)), 'OpenAI posts show first');
    await page.click('#more');
    await page.click('#open-sources');
    await page.click('button[aria-label="Mute OpenAI"]');
    await page.click('#sources-close');
    await page.waitForFunction(() => ![...document.querySelectorAll('#reads-list > li[data-link] h3 a')].some((a) => /OpenAI/.test(a.textContent ?? '')));
    await page.reload();
    await page.waitForFunction(() => document.querySelectorAll('#reads-list > li[data-link]').length > 0);
    assert.equal((await sourcesOf(page)).some((t) => /OpenAI/.test(t)), false, 'still muted after a reload');
    await page.click('#more');
    await page.click('#open-sources');
    assert.match(await page.locator('#sources-list').innerText(), /OpenAI[\s\S]*Muted/);
    await page.click('button[aria-label="Unmute OpenAI"]');
    await page.click('#sources-close');
    await page.waitForFunction(() => [...document.querySelectorAll('#reads-list > li[data-link] h3 a')].some((a) => /OpenAI/.test(a.textContent ?? '')));
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('signed in, a blog muted on another device is left out, and muting one here is sent to the server', async () => {
    const { page, context, problems } = await open('/', { signedIn: true, serverMuted: ['OpenAI'] });
    await page.waitForFunction(() => document.querySelectorAll('#reads-list > li[data-link]').length > 0);
    await page.waitForFunction(() => ![...document.querySelectorAll('#reads-list > li[data-link] h3 a')].some((a) => /OpenAI/.test(a.textContent ?? '')));
    await page.click('#more');
    await page.click('#open-sources');
    assert.match(await page.locator('#sources-list').innerText(), /OpenAI[\s\S]*Muted/);
    await page.click('button[aria-label="Mute Hugging Face"]');
    await page.waitForTimeout(1500);
    const sent = (behaviour.stateBodies.map((b) => JSON.parse(b)) as { mutes?: { source: string; muted: boolean }[] }[]).flatMap((b) => b.mutes ?? []);
    assert.deepEqual(sent.map((m) => [m.source, m.muted]), [['Hugging Face', true]]);
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('a muted word hides Tech posts that contain it, stays after a reload, and is sent to the server when signed in', async () => {
    const { page, context, problems } = await open('/', { signedIn: true });
    await waitForRows(page, 20);
    assert.ok((await sourcesOf(page)).some((t) => /OpenAI/.test(t)), 'OpenAI posts show first');
    await page.click('#more');
    await page.click('#open-sources');
    await page.fill('#words-input', '  OPENAI ');
    await page.click('#words-form button[type="submit"]');
    assert.equal(await page.inputValue('#words-input'), '');
    assert.match(await page.locator('#words-list').innerText(), /openai/);
    await page.click('#sources-close');
    await page.waitForFunction(() => ![...document.querySelectorAll('#reads-list > li[data-link] h3 a')].some((a) => /OpenAI/.test(a.textContent ?? '')));
    await page.waitForTimeout(1500);
    const sent = (behaviour.stateBodies.map((b) => JSON.parse(b)) as { mutes?: { source: string; muted: boolean }[] }[]).flatMap((b) => b.mutes ?? []);
    assert.deepEqual(sent.map((m) => [m.source, m.muted]), [['word:openai', true]]);
    behaviour.serverMuted = sent.map((m) => m.source);
    await page.reload();
    await page.waitForFunction(() => document.querySelectorAll('#reads-list > li[data-link]').length > 0);
    assert.equal((await sourcesOf(page)).some((t) => /OpenAI/.test(t)), false, 'still muted after a reload');
    await page.click('#more');
    await page.click('#open-sources');
    await page.click('button[aria-label="Stop muting openai"]');
    await page.click('#sources-close');
    await page.waitForFunction(() => [...document.querySelectorAll('#reads-list > li[data-link] h3 a')].some((a) => /OpenAI/.test(a.textContent ?? '')));
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('j and k move between posts, s saves and m marks read, and typing in search is left alone', async () => {
    const { page, context, problems } = await open('/');
    await waitForRows(page, 20);
    const current = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.link ?? '');
    const links = await page.locator('#reads-list > li[data-link]').evaluateAll((els: HTMLElement[]) => els.map((e) => e.dataset.link!));
    await page.keyboard.press('j');
    assert.equal(await current(), links[0]);
    await page.keyboard.press('j');
    assert.equal(await current(), links[1]);
    await page.keyboard.press('k');
    assert.equal(await current(), links[0]);
    await page.keyboard.press('s');
    assert.equal(await rows(page).first().locator('[data-save]').getAttribute('aria-pressed'), 'true');
    await page.keyboard.press('m');
    assert.equal(await rows(page).first().locator('[data-toggle]').getAttribute('aria-pressed'), 'true');
    await page.keyboard.press('m');
    assert.equal(await rows(page).first().locator('[data-toggle]').getAttribute('aria-pressed'), 'false');
    await page.fill('#search', 'j');
    await page.keyboard.press('s');
    assert.equal(await page.inputValue('#search'), 'js', 'the keys type into the field');
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('a followed word marks the posts that hold it and gets a Following chip', async () => {
    const { page, context, problems } = await open('/');
    await waitForRows(page, 20);
    assert.equal(await page.locator('button[data-category="Following"]').count(), 0);
    await page.click('#more');
    await page.click('#open-sources');
    await page.fill('#follow-input', 'Quokka');
    await page.click('#follow-form button[type="submit"]');
    await page.click('#sources-close');
    await page.waitForSelector('button[data-category="Following"]');
    assert.match(await page.locator('#reads-list').innerText(), /Following: quokka/);
    await page.click('button[data-category="Following"]');
    await waitForRows(page, 1);
    assert.match(await rows(page).first().innerText(), /Quokka scheduling/);
    await page.reload();
    await page.waitForSelector('button[data-category="Following"]');
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('the menu RSS link is the feed of the lane that is open', async () => {
    const { page, context, problems } = await open('/');
    await waitForRows(page, 20);
    assert.equal(await page.locator('#rss-link').getAttribute('href'), '/reads.xml');
    await page.click('button[data-lane="news"]');
    await page.waitForFunction(() => document.querySelector('#rss-link')!.getAttribute('href') === '/reads/news.xml');
    await page.click('button[data-lane="environment"]');
    await page.waitForFunction(() => document.querySelector('#rss-link')!.getAttribute('href') === '/reads/environment.xml');
    await page.click('#category-chips button:has-text("Tech")');
    await page.waitForFunction(() => document.querySelector('#rss-link')!.getAttribute('href') === '/reads.xml');
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('a link with lane=environment opens the Environment view', async () => {
    const { page, context, problems } = await open('/?news=1&lane=environment');
    await waitForRows(page, 3);
    assert.equal(await pressed(page, 'button[data-lane="environment"]'), 'true');
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('a link into the news view draws the news at once', async () => {
    const { page, context, problems } = await open('/?news=1');
    await waitForRows(page, 4);
    assert.equal(await pressed(page, 'button[data-news]'), 'true');
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('signed out, Summarise asks the reader to sign in and sends nothing', async () => {
    const { page, context, problems } = await open('/');
    await waitForRows(page, 20);
    await rows(page).first().locator('[data-summarise]').click();
    await page.getByText('Sign in to summarise posts').waitFor();
    assert.deepEqual(behaviour.summaryRequests, []);
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('signed in, Summarise sends only the link and shows the bullets', async () => {
    const { page, context, problems } = await open('/', { signedIn: true });
    await waitForRows(page, 20);
    const link = await rows(page).first().getAttribute('data-link');
    await rows(page).first().locator('[data-summarise]').click();
    await page.getByText('AI summary').waitFor();
    assert.deepEqual(behaviour.summaryRequests.map((b) => JSON.parse(b)), [{ link }], 'the request carries the link and nothing else');
    assert.match(await rows(page).first().innerText(), /First point[\s\S]*Second point/);
    await page.click('[data-summary-hide]');
    await page.getByText('AI summary').waitFor({ state: 'detached' });
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('a refused summary shows the reason it was given', async () => {
    const reply = { status: 422, body: { error: 'unreadable', reason: 'This post is no longer in the list, so it cannot be summarised.' } };
    const { page, context, problems } = await open('/', { signedIn: true, summaryReply: reply }, [/status of 422/]);
    await waitForRows(page, 20);
    await rows(page).first().locator('[data-summarise]').click();
    await page.getByText('no longer in the list').waitFor();
    assert.deepEqual(problems, []);
    await context.close();
  });

  // Opens News with the story that BBC News and The Guardian share, and picks it.
  async function openStory(overrides: Partial<Behaviour>, ignore: RegExp[] = []) {
    const opened = await open('/', { stories: true, ...overrides }, ignore);
    await waitForRows(opened.page, 20);
    await opened.page.click('button[data-news]');
    await opened.page.locator('#news-stories li button').first().waitFor();
    await opened.page.locator('#news-stories li button').first().click();
    await opened.page.locator('#story-sum').waitFor();
    return opened;
  }

  async function openCoverageStory(lane = 'news', overrides: Partial<Behaviour> = {}, ignore: RegExp[] = []) {
    const opened = await open('/', { coverage: true, ...overrides }, ignore);
    await waitForRows(opened.page, 20);
    await opened.page.click(`button[data-lane="${lane}"]`);
    await opened.page.locator('#news-stories li button').first().waitFor();
    await opened.page.locator('#news-stories li button').first().click();
    await opened.page.locator('#story-compare').waitFor();
    return opened;
  }

  const coverageChoices = (page: any): Promise<string[]> => page.locator('#coverage-cards select').evaluateAll((selects: HTMLSelectElement[]) => selects.map((s) => s.value));
  const showCoverageOriginals = async (page: any) => {
    if (!(await page.locator('#coverage-originals').evaluate((el: HTMLDetailsElement) => el.open))) {
      await page.locator('#coverage-originals > summary').click();
    }
  };

  it('exploration preserves original feed text and outlet choices; opening only looks up saved insights', async () => {
    const { page, context, problems } = await openCoverageStory();
    const requests: string[] = [];
    page.on('request', (req: any) => {
      const path = new URL(req.url()).pathname;
      if (path.startsWith('/api/') || path.startsWith('/reads.')) requests.push(path);
    });
    const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }));
    await page.click('#story-compare');
    await page.locator('#coverage-dialog[open]').waitFor();
    assert.match(await page.locator('#coverage-purpose').innerText(), /Find another article that adds useful details/);
    assert.equal(await page.locator('#coverage-originals').evaluate((el: HTMLDetailsElement) => el.open), false, 'the complete report browser is secondary to choosing a useful read');
    await showCoverageOriginals(page);
    assert.equal(await page.locator('#coverage-count').innerText(), 'Showing 3 of 4 publishers');
    assert.equal(new Set(await coverageChoices(page)).size, 3);
    assert.match(await page.locator('#coverage-note').innerText(), /headlines and short previews/);
    const names = ['Al Jazeera', 'BBC News', 'CNBC', 'The Guardian'];
    for (const name of names) {
      if (!(await coverageChoices(page)).includes(name)) await page.locator('#coverage-cards select').first().selectOption(name);
      const card = page.locator('#coverage-cards article').filter({ has: page.locator(`select option:checked[value="${name}"]`) });
      const expected = coveragePosts(Date.now()).find((p) => p.source === name)!;
      assert.equal(await card.locator('h3').textContent(), expected.title);
      assert.equal(await card.locator('[data-coverage-description]').textContent(), expected.summary || 'This publisher has not supplied a preview.');
      assert.equal(await card.locator('a').getAttribute('href'), expected.link);
      assert.equal(await card.locator('a').getAttribute('target'), '_blank');
      assert.ok(await card.locator('time').getAttribute('datetime'));
      assert.equal(await card.locator('img[src="x"]').count(), 0, 'feed markup remains literal text');
      const optionNames = await card.locator('option').allTextContents();
      assert.deepEqual(optionNames, names);
      const selected = await coverageChoices(page);
      const disabled = await card.locator('option:disabled').allTextContents();
      assert.deepEqual(disabled.sort(), selected.filter((n) => n !== name).sort());
    }
    assert.deepEqual(requests, ['/api/story-coverage']);
    assert.ok(behaviour.coverageRequests.every((r) => JSON.parse(r).make === false));
    assert.deepEqual(behaviour.storyRequests, []);
    assert.deepEqual(behaviour.summaryRequests, []);
    assert.equal(await page.evaluate(() => JSON.stringify({ ...localStorage })), stored);
    assert.equal(await page.locator('#coverage-cards').innerText().then((s: string) => /agreement|conflict|bias score/i.test(s)), false);
    await page.keyboard.press('Escape');
    await page.locator('#coverage-dialog').waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'story-compare');
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('comparison keeps manual choices on redraw, resets on reopening, and closes on story navigation', async () => {
    const { page, context, problems } = await openCoverageStory();
    await page.click('#story-compare');
    await showCoverageOriginals(page);
    const initial = await coverageChoices(page);
    const omitted = ['Al Jazeera', 'BBC News', 'CNBC', 'The Guardian'].find((n) => !initial.includes(n))!;
    await page.locator('#coverage-cards select').first().selectOption(omitted);
    const changed = await coverageChoices(page);
    await page.evaluate(() => window.dispatchEvent(new StorageEvent('storage', { key: 'reads:read:v1' })));
    assert.deepEqual(await coverageChoices(page), changed);
    await page.click('#coverage-close');
    await page.click('#story-compare');
    assert.deepEqual(await coverageChoices(page), initial);
    await page.goBack();
    await page.locator('#coverage-dialog').waitFor({ state: 'hidden' });
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('signed-in readers explicitly request both insight types with a reference, citations and intact original text', async () => {
    const { page, context, problems } = await openCoverageStory('news', { signedIn: true });
    await page.click('#story-compare');
    await page.locator('#coverage-generate').waitFor();
    assert.equal(behaviour.coverageRequests.length, 1);
    assert.equal(JSON.parse(behaviour.coverageRequests[0]!).make, false);
    const reference = await page.locator('#coverage-reference a').first().getAttribute('href');
    await page.click('#coverage-generate');
    await page.locator('#coverage-insights h3').first().waitFor();
    assert.deepEqual(await page.locator('#coverage-insights h3').allTextContents(), ['What else can I learn?', 'What does each report focus on?']);
    const focusCard = page.locator('#coverage-insights section').nth(1).locator('article').first();
    assert.match(await focusCard.locator('h4').innerText(), /This preview highlights/);
    assert.equal(await focusCard.locator('[data-coverage-evidence]').isVisible(), false, 'the comparison explains the focus before offering the supporting wording');
    await focusCard.locator('summary').click();
    assert.equal(await focusCard.locator('[data-coverage-evidence]').isVisible(), true);
    assert.ok(await page.locator('#coverage-insights section').first().getByRole('link', { name: /Read article from/ }).count() >= 1);
    const made = JSON.parse(behaviour.coverageRequests[1]!);
    assert.equal(made.make, true);
    assert.equal(made.baseline, reference);
    assert.ok(made.links.includes(reference));
    assert.deepEqual(Object.keys(made).sort(), ['baseline', 'links', 'make']);
    assert.equal(await page.locator('#coverage-generate').count(), 0);
    assert.ok(await page.locator('[data-coverage-evidence]').count() >= 3);
    const texts = await page.locator('[data-coverage-evidence]').allTextContents();
    assert.ok(texts.every((t: string) => coveragePosts(Date.now()).some((p) => p.summary === t)));
    assert.equal(await page.locator('#coverage-insights img[src="x"]').count(), 0);
    for (const date of await page.locator('#coverage-insights time').evaluateAll((els: HTMLTimeElement[]) => els.map((e) => e.dateTime))) assert.ok(Number.isFinite(Date.parse(date)));
    assert.equal(await page.locator('#coverage-reference a').first().getAttribute('href'), reference, 'swapping original cards does not change the reference');
    await context.route('https://coverage.example/**', (route: any) => route.fulfill({ status: 200, contentType: 'text/html', body: '<p>Original article</p>' }));
    const recommendation = page.locator('#coverage-insights section').first().getByRole('link', { name: /Read article from/ }).first();
    const recommendedLink = await recommendation.getAttribute('href');
    const original = context.waitForEvent('page');
    await recommendation.click();
    await (await original).close();
    assert.equal(await page.evaluate((link: string) => !!JSON.parse(localStorage.getItem('reads:read:v1') || '{}')[link], recommendedLink), true, 'reading a suggested article updates read state');
    assert.equal(await page.locator('#coverage-dialog').evaluate((el: HTMLDialogElement) => el.open), true, 'the guide stays open after following a suggestion');
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.locator('#coverage-dialog').evaluate((d: HTMLElement) => d.scrollWidth <= d.clientWidth), true, 'insights fit a phone screen');
    await page.locator('#coverage-insights').evaluate((el: HTMLElement) => el.scrollIntoView({ block: 'start' }));
    const dialogBounds = await page.locator('#coverage-dialog').boundingBox();
    const closeBounds = await page.locator('#coverage-close').boundingBox();
    assert.ok(closeBounds && dialogBounds && closeBounds.y >= dialogBounds.y && closeBounds.y + closeBounds.height <= dialogBounds.y + dialogBounds.height, 'the close button remains in view while scrolling insights');
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('anonymous readers see shared saved insights without creating new ones', async () => {
    const p = coveragePosts(Date.now()).filter((p) => p.link.startsWith('https://coverage.example/news/')).slice(0, 2);
    const analysis = { sources: p.map((p) => ({ ...p, outlet: p.source })), total: 2, madeAt: Date.now(), insights: {
      additions: [{ source: 1, field: 'summary', focus: 'Response' }], differences: [],
    } };
    const { page, context, problems } = await openCoverageStory('news', { coverageLookup: { status: 200, body: { analysis, cached: true } } });
    await page.click('#story-compare');
    await page.locator('[data-coverage-evidence]').waitFor();
    assert.equal(await page.locator('[data-coverage-evidence]').textContent(), p[1]!.summary);
    assert.equal(await page.locator('#coverage-insights img[src="x"]').count(), 0);
    assert.equal(await page.locator('#coverage-generate').count(), 0);
    assert.ok(behaviour.coverageRequests.every((r) => !JSON.parse(r).make));
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('anonymous cache misses offer sign-in without spending AI; originals remain accessible', async () => {
    const { page, context, problems } = await openCoverageStory();
    await page.click('#story-compare');
    await page.locator('#coverage-action a').waitFor();
    assert.match(await page.locator('#coverage-action a').getAttribute('href'), /^\/auth\/login\?next=/);
    assert.equal(await page.locator('#coverage-generate').count(), 0);
    assert.ok(await page.locator('#coverage-cards a').count() >= 2);
    assert.equal(behaviour.coverageRequests.length, 1);
    assert.deepEqual(problems, []);
    await context.close();
  });

  for (const failure of [
    { status: 429, body: { error: 'coverage-limit' }, message: /daily allowance/ },
    { status: 503, body: { error: 'off' }, message: /currently unavailable/ },
    { status: 202, body: { pending: true }, message: /already in progress/ },
    { status: 200, body: { analysis: { sources: [], total: 0, madeAt: Date.now(), insights: { additions: [], differences: [], reason: 'sparse' } } }, message: /do not show enough different detail/ },
  ]) it(`coverage keeps originals usable for ${failure.status} fallback responses`, async () => {
    const { page, context, problems } = await openCoverageStory('news', { coverageLookup: failure }, [/console error:.*(?:429|503)/]);
    await page.click('#story-compare');
    await page.waitForFunction(() => !document.querySelector('#coverage-action')!.textContent!.includes('Looking for'));
    assert.match(await page.locator('#coverage-dialog').innerText(), failure.message);
    await showCoverageOriginals(page);
    assert.ok(await page.locator('#coverage-cards a').count() >= 2);
    if (failure.status === 202) {
      assert.equal(await page.locator('#coverage-generate').textContent(), 'Check again');
      behaviour.coverageLookup = { status: 200, body: { cached: false } };
      await page.click('#coverage-generate');
      await page.locator('#coverage-action a').waitFor();
      assert.ok(behaviour.coverageRequests.every((r) => !JSON.parse(r).make), 'checking a pending public result never creates an analysis');
    }
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('a coverage response arriving after closing the dialog cannot repopulate it', async () => {
    const { page, context, problems } = await openCoverageStory('news', { signedIn: true });
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => { finish = resolve; });
    let started!: () => void;
    const pending = new Promise<void>((resolve) => { started = resolve; });
    await context.route('**/api/story-coverage', async (route: any) => {
      started();
      await gate;
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{"cached":false}' });
    });
    await page.click('#story-compare');
    await pending;
    await page.keyboard.press('Escape');
    await page.locator('#coverage-dialog').waitFor({ state: 'hidden' });
    finish();
    await page.waitForLoadState('networkidle');
    assert.equal(await page.locator('#coverage-action').textContent(), '');
    assert.equal(await page.locator('#coverage-insights').textContent(), '');
    assert.deepEqual(problems, []);
    await context.close();
  });

  for (const lane of ['environment', 'invention']) it(`comparison supports two-outlet ${lane} stories and stacks cards on phones`, async () => {
    const { page, context, problems } = await openCoverageStory(lane);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.click('#story-compare');
    await showCoverageOriginals(page);
    assert.equal(await page.locator('#coverage-count').innerText(), 'Showing 2 of 2 publishers');
    const cards = page.locator('#coverage-cards > article');
    assert.equal(await cards.count(), 2);
    const desktop = await cards.evaluateAll((els: HTMLElement[]) => els.map((e) => ({ x: e.getBoundingClientRect().x, y: e.getBoundingClientRect().y })));
    assert.equal(desktop[0].y, desktop[1].y);
    assert.ok(desktop[1].x > desktop[0].x);
    await page.setViewportSize({ width: 390, height: 844 });
    const mobile = await cards.evaluateAll((els: HTMLElement[]) => els.map((e) => ({ x: e.getBoundingClientRect().x, y: e.getBoundingClientRect().y })));
    assert.equal(mobile[0].x, mobile[1].x);
    assert.ok(mobile[1].y > mobile[0].y);
    assert.equal(await page.locator('#coverage-dialog').evaluate((d: HTMLElement) => d.scrollWidth <= d.clientWidth), true);
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => !!document.activeElement?.closest('#coverage-dialog')), true);
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'story-compare');
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('comparison respects outlet filters and needs at least two eligible outlets', async () => {
    const { page, context, problems } = await openCoverageStory();
    await page.click('button[data-source="BBC News"]');
    await page.locator('#news-stories li button').first().click();
    assert.equal(await page.locator('#story-compare').isDisabled(), true);
    await page.click('button[data-source="The Guardian"]');
    await page.locator('#news-stories li button').first().click();
    assert.equal(await page.locator('#story-compare').isDisabled(), false);
    await page.click('#story-compare');
    await showCoverageOriginals(page);
    assert.equal(await page.locator('#coverage-count').innerText(), 'Showing 2 of 2 publishers');
    assert.deepEqual((await coverageChoices(page)).sort(), ['BBC News', 'The Guardian']);
    await page.keyboard.press('Escape');
    await page.fill('#search', 'does not exist');
    await page.getByText('No posts match “does not exist”').waitFor();
    await page.click('#story-compare');
    await showCoverageOriginals(page);
    assert.equal(await page.locator('#coverage-count').innerText(), 'Showing 2 of 2 publishers', 'search does not remove coverage from the story');
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('opening an original article from comparison uses the normal read state', async () => {
    const { page, context, problems } = await openCoverageStory();
    await context.route('https://coverage.example/**', (route: any) => route.fulfill({ status: 200, contentType: 'text/html', body: '<p>Original article</p>' }));
    await page.click('#story-compare');
    await showCoverageOriginals(page);
    const link = page.locator('#coverage-cards a').first();
    const href = await link.getAttribute('href');
    const popup = context.waitForEvent('page');
    await link.click();
    await (await popup).close();
    assert.equal(await page.evaluate((l: string) => !!JSON.parse(localStorage.getItem('reads:read:v1') || '{}')[l], href), true);
    await page.keyboard.press('Escape');
    const row = rows(page).filter({ has: page.locator(`a[href="${href}"]`) });
    assert.equal(await row.locator('[data-toggle]').getAttribute('aria-pressed'), 'true');
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('a story that already has a summary shows it at once, for free, and Hide and Summary toggle it', async () => {
    const cached = { bullets: ['Cached point one', 'Cached point two'], outlets: ['BBC News', 'The Guardian'], madeAt: Date.now() - 2 * HOUR, cached: true };
    const { page, context, problems } = await openStory({ signedIn: true, storyLookup: { status: 200, body: cached } });
    await page.getByText('Cached point one').waitFor();
    assert.deepEqual(behaviour.storyRequests.map((b) => JSON.parse(b).make), [false], 'only a look was made, nothing was written');
    assert.equal(JSON.parse(behaviour.storyRequests[0]!).links.length, 2);
    const panel = await page.locator('#story-panel').innerText();
    assert.match(panel, /Story summary/);
    assert.match(panel, /BBC News, The Guardian/);
    assert.doesNotMatch(panel, /Reported by/);
    await page.click('[data-story-hide]');
    await page.locator('#story-panel').waitFor({ state: 'hidden' });
    await page.click('#story-sum');
    await page.getByText('Cached point two').waitFor();
    assert.equal(behaviour.storyRequests.length, 1, 'showing it again asks nothing');
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('with no summary yet the panel stays closed until Summarise is pressed, then shows what was written', async () => {
    const { page, context, problems } = await openStory({ signedIn: true });
    // The look for a summary has been answered with "none", and the panel is still closed.
    for (let i = 0; i < 50 && behaviour.storyRequests.length < 1; i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(behaviour.storyRequests.length, 1);
    assert.equal(await page.locator('#story-panel').isHidden(), true, 'nothing to show before a press');
    await page.click('#story-sum');
    await page.getByText('Story point one').waitFor();
    assert.deepEqual(behaviour.storyRequests.map((b) => JSON.parse(b).make), [false, true]);
    assert.match(await page.locator('#story-panel').innerText(), /From the titles and descriptions of 2 outlets/);
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('signed out, a story\'s Summarise shows one sign-in link that goes straight to Google and back to this story, and sends nothing', async () => {
    const { page, context, problems } = await openStory({});
    await page.click('#story-sum');
    const link = page.getByRole('link', { name: 'Sign in with Google' });
    await link.waitFor();
    // One link and nothing else.
    assert.equal((await page.locator('#story-panel').innerText()).trim(), 'Sign in with Google');
    const href = (await link.getAttribute('href'))!;
    assert.ok(href.startsWith('/auth/login?next='), href);
    const next = new URL(decodeURIComponent(href.slice('/auth/login?next='.length)), 'http://x');
    assert.equal(next.pathname, '/');
    assert.equal(next.searchParams.get('news'), '1');
    assert.equal(next.searchParams.get('summarise'), '1');
    assert.ok(next.searchParams.get('story'), 'the story is in the address it returns to');
    assert.deepEqual(behaviour.storyRequests, []);
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('coming back from signing in with ?summarise=1 writes the picked story\'s summary without a press', async () => {
    const first = await openStory({ signedIn: true });
    const story = new URL(first.page.url()).searchParams.get('story')!;
    await first.context.close();
    const { page, context, problems } = await open(`/?news=1&story=${encodeURIComponent(story)}&summarise=1`, { stories: true, signedIn: true });
    await page.getByText('Story point one').waitFor();
    // A free look may come first; what matters is that exactly one summary is written, with no click.
    assert.deepEqual(behaviour.storyRequests.map((b) => JSON.parse(b).make).filter(Boolean), [true]);
    await page.waitForFunction(() => !location.search.includes('summarise'));
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('a summary that failed the fact check shows one outlet\'s own words instead', async () => {
    const fallback = { status: 200, body: { fallback: { outlet: 'BBC News', text: 'Dock workers have stopped work.', link: 'https://news.example.com/1' } } };
    const { page, context, problems } = await openStory({ signedIn: true, storyMake: fallback });
    await page.click('#story-sum');
    await page.getByText('did not match the posts').waitFor();
    assert.match(await page.locator('#story-panel').innerText(), /Dock workers have stopped work\./);
    assert.equal(await page.getByText('Read on BBC News').getAttribute('href'), 'https://news.example.com/1');
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('says so when the posts cannot be loaded', async () => {
    const { page, context, problems } = await open('/', { readsStatus: 500 }, [/status of 500/]);
    await page.getByText('Posts could not be loaded').waitFor();
    assert.deepEqual(problems, []);
    await context.close();
  });
});
