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
import { encodeVector } from '../src/lib/news/stories.ts';

const DIST = resolve(process.env.DIST_DIR ?? 'dist');
const HOUR = 3_600_000;

// ---- fixtures ----------------------------------------------------------------------------------------------------------

interface Post { source: string; title: string; link: string; date: string; summary: string; categories?: string[]; section?: string; lane?: string }

// Topics need 10 posts to get a chip (MIN_TOPIC_POSTS), and a page is 20 posts, so: 12 + 12 posts, 20 of them on the first page.
const BLOG_SOURCES: [string, string][] = [['OpenAI', 'AI and ML'], ['Hugging Face', 'AI and ML'], ['Netflix', 'Infrastructure'], ['Cloudflare', 'Infrastructure']];

// Links go to the sites the Worker may fetch (src/lib/sources/summary-hosts.ts), or the page shows no Summarise button for them.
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
// A third outlet that joins the same story, 10 minutes ago, so the story has 3 outlets and 2 of them are new: it is rising.
const risingPost = (now: number): Post => ({ source: 'Reuters', section: 'World', title: 'World headline reported by a third outlet', link: 'https://news.example.com/rising', date: new Date(now - 10 * 60_000).toISOString(), summary: '' });

function storyVectors(now: number, rising = false): Record<string, string> {
  let seed = 7;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32 - 0.5;
  };
  const own = () => Array.from({ length: 16 }, random);
  const shared = own();
  const vectors: Record<string, string> = {};
  for (const p of [...newsPosts(now), ...fillerNews(now), ...(rising ? [risingPost(now)] : [])]) vectors[p.link] = encodeVector(p.link.endsWith('news.example.com/1') || p.link.endsWith('news.example.com/2') || p.link.endsWith('news.example.com/rising') ? shared : own());
  return vectors;
}

// ---- the local site ----------------------------------------------------------------------------------------------------

interface Behaviour {
  authEnabled: boolean;
  signedIn: boolean;
  // The blogs the server says the signed-in visitor muted, and the bodies posted to /api/state.
  serverMuted: string[];
  stateBodies: string[];
  readsStatus: number;
  newsStatus: number;
  summaryRequests: string[];
  summaryReply: { status: number; body: unknown };
  // The story tests: more news posts with vectors, what /api/story-summary answers to a look and to a press, and what it was asked.
  stories: boolean;
  // With `stories`: a third outlet joins the shared story just now, so it is rising.
  rising: boolean;
  storyRequests: string[];
  storyLookup: { status: number; body: unknown };
  storyMake: { status: number; body: unknown };
}

const STORY_MADE = { bullets: ['Story point one', 'Story point two', 'Story point three'], outlets: ['BBC News', 'The Guardian'], madeAt: Date.now(), cached: false };
const defaults = (): Behaviour => ({
  authEnabled: true,
  signedIn: false,
  serverMuted: [],
  stateBodies: [],
  readsStatus: 200,
  newsStatus: 200,
  summaryRequests: [],
  summaryReply: { status: 200, body: { bullets: ['First point', 'Second point'], cached: false } },
  stories: false,
  rising: false,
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
      return reply(res, 200, { authEnabled: behaviour.authEnabled, user, ...(user ? { state: { read: {}, saved: {}, muted: behaviour.serverMuted } } : {}) });
    }
    if (path === '/api/state') {
      if (req.method === 'POST') behaviour.stateBodies.push(await readBody(req));
      return reply(res, 200, req.method === 'POST' ? { ok: true } : { read: {}, saved: {}, muted: behaviour.serverMuted });
    }
    if (path === '/api/feeds') return reply(res, behaviour.signedIn ? 200 : 401, behaviour.signedIn ? { feeds: [], items: [] } : { error: 'Sign in first' });
    if (path === '/api/news-status') return reply(res, 200, { on: true });
    if (path === '/api/news') {
      if (behaviour.newsStatus !== 200) return reply(res, behaviour.newsStatus, { error: 'down' });
      return reply(res, 200, { items: behaviour.stories ? [...newsPosts(now), ...fillerNews(now), ...(behaviour.rising ? [risingPost(now)] : [])] : newsPosts(now), feeds: [] });
    }
    if (path === '/api/social/feed') return reply(res, 200, { posts: [] });
    if (path === '/api/social/stories') return reply(res, 200, { stories: [] });
    if (path === '/api/bluesky-card') return reply(res, 200, null);
    if (path === '/api/bluesky') return reply(res, 200, { items: [] });
    if (path === '/api/news-vectors') return reply(res, 200, { vectors: behaviour.stories ? storyVectors(now, behaviour.rising) : {} });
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
  return new Promise((done, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      done(server);
    });
  });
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

  const readCount = (page: any) => page.locator('#reads-list > li[data-link] [data-toggle][aria-pressed="true"]').count();
  // Scrolls down in steps, as a reader would, so that each step is a scroll event.
  const scrollDown = async (page: any, total: number) => {
    for (let y = 0; y < total; y += 150) {
      await page.evaluate((to: number) => window.scrollTo(0, to), Math.min(y + 150, total));
      await page.waitForTimeout(40);
    }
    await page.waitForTimeout(150);
  };
  const switchScrollRead = async (page: any) => {
    await page.click('#more');
    await page.click('#scroll-read');
    await page.keyboard.press('Escape');
  };

  it('scrolling past posts does nothing until Mark read on scroll is switched on', async () => {
    const { page, context, problems } = await open('/');
    await waitForRows(page, 20);
    assert.equal(await page.locator('#scroll-read').getAttribute('aria-checked'), 'false');
    await scrollDown(page, 1200);
    assert.equal(await readCount(page), 0);
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('with it on, posts that left the top while scrolling down are marked read, those still showing are not, and scrolling up marks none', async () => {
    const { page, context, problems } = await open('/');
    await waitForRows(page, 20);
    await switchScrollRead(page);
    assert.equal(await page.locator('#scroll-read').getAttribute('aria-checked'), 'true');
    await scrollDown(page, 1200);
    const marked = await readCount(page);
    assert.ok(marked > 0, 'rows above the top are read');
    const flags: { read: boolean; bottom: number }[] = await rows(page).evaluateAll((lis: HTMLElement[]) =>
      lis.map((li) => ({ read: li.querySelector('[data-toggle]')!.getAttribute('aria-pressed') === 'true', bottom: li.getBoundingClientRect().bottom })),
    );
    assert.ok(flags.filter((f) => f.bottom <= 0).every((f) => f.read), 'every row above the top is read');
    assert.ok(flags.filter((f) => f.bottom > 0).every((f) => !f.read), 'rows still on screen are not');
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(200);
    assert.equal(await readCount(page), marked, 'scrolling up marked nothing new');
    await page.reload();
    await waitForRows(page, 20);
    assert.equal(await page.locator('#scroll-read').getAttribute('aria-checked'), 'true', 'the setting is kept');
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('in the Unread tab, marking on scroll leaves the rows where they are', async () => {
    const { page, context, problems } = await open('/');
    await waitForRows(page, 20);
    await switchScrollRead(page);
    await page.click('#tab-unread');
    await waitForRows(page, 20);
    await scrollDown(page, 900);
    assert.equal(await rows(page).count(), 20, 'no row was removed');
    assert.ok((await readCount(page)) > 0);
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('the setting syncs: signed in it is sent as pref:scroll-read, and another device that has it starts with it on', async () => {
    const { page, context, problems } = await open('/', { signedIn: true });
    await waitForRows(page, 20);
    await switchScrollRead(page);
    await page.waitForTimeout(1500);
    const sent = (behaviour.stateBodies.map((b) => JSON.parse(b)) as { mutes?: { source: string; muted: boolean }[] }[]).flatMap((b) => b.mutes ?? []);
    assert.equal(sent.filter((m) => m.source === 'pref:scroll-read' && m.muted).length, 1);
    await context.close();
    const other = await open('/', { signedIn: true, serverMuted: ['pref:scroll-read'] });
    await waitForRows(other.page, 20);
    await other.page.waitForFunction(() => document.getElementById('scroll-read')!.getAttribute('aria-checked') === 'true');
    // It is not listed as a muted blog or word.
    await other.page.click('#more');
    await other.page.click('#open-sources');
    assert.doesNotMatch(await other.page.locator('#sources-sheet').innerText(), /pref:|scroll-read/);
    assert.deepEqual(problems, []);
    assert.deepEqual(other.problems, []);
    await other.context.close();
  });

  it('draws the first page of posts and the topic chips without errors', async () => {
    const { page, context, problems } = await open('/');
    await waitForRows(page, 20);
    // The full list replaces the short list the page first drew.
    await page.waitForFunction(() => document.querySelector('#load-more') && !(document.querySelector('#more-posts') as HTMLElement).hidden);
    const chips = await page.locator('#category-chips button:visible').allTextContents();
    assert.deepEqual(chips.map((c: string) => c.trim()), ['Tech', 'News', 'Environment', 'AI and ML', 'Infrastructure']);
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

  it('keeps a gap after Saved when the count reaches two digits', async () => {
    const { page, context, problems } = await open('/');
    await page.setViewportSize({ width: 375, height: 812 });
    await waitForRows(page, 20);
    for (let i = 0; i < 10; i++) await rows(page).nth(i).locator('[data-save]').click();
    const count = page.locator('#saved-count');
    assert.equal(await count.innerText(), '10');
    for (const tab of ['#tab-all', '#tab-saved']) {
      await page.click(tab);
      const gap = await count.evaluate((el: HTMLElement) =>
        el.getBoundingClientRect().left - el.parentElement!.getBoundingClientRect().right);
      assert.ok(gap >= 4, `Saved count gap was ${gap}px`);
    }
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('a different login cannot see or upload the expired account’s local state', async () => {
    const { page, context, problems } = await open('/');
    await waitForRows(page, 20);
    await page.evaluate(() => {
      const at = Date.now();
      localStorage.setItem('reads:synced-user:v1', 'expired-account');
      localStorage.setItem('reads:saved:v1', JSON.stringify({
        'https://example.com/private': { at, item: { title: 'Private', source: 'Secret', date: new Date(at).toISOString() } },
      }));
      localStorage.setItem('reads:pending:v1', JSON.stringify({ 'https://example.com/private': { read: true, at } }));
    });
    behaviour.signedIn = true;
    behaviour.serverMuted = ['pref:scroll-read'];
    await page.reload();
    await page.waitForFunction(() => document.getElementById('scroll-read')!.getAttribute('aria-checked') === 'true');
    assert.equal(await page.locator('#saved-count').textContent(), '');
    assert.deepEqual(behaviour.stateBodies, []);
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
    assert.deepEqual(segs.map((g: string) => g.replace(/\d+$/, '').trim()), ['Tech', 'News', 'Environment']);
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

  it('the RSS links follow the lane that is open', async () => {
    const { page, context, problems } = await open('/');
    await waitForRows(page, 20);
    assert.equal(await page.locator('#rss-link').getAttribute('href'), '/reads.xml');
    await page.click('button[data-lane="news"]');
    await page.waitForFunction(() => document.querySelector('#rss-link')!.getAttribute('href') === '/reads/news.xml');
    await page.click('button[data-lane="environment"]');
    await page.waitForFunction(() => document.querySelector('#rss-link')!.getAttribute('href') === '/reads/environment.xml');
    assert.deepEqual(await page.locator('[data-current-rss]').evaluateAll((links: HTMLAnchorElement[]) => links.map((link) => link.getAttribute('href'))), Array(3).fill('/reads/environment.xml'));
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

  it('puts Bluesky first across tags only after Enter and clears results on edit', async () => {
    const { page, context, problems } = await open('/?news=1');
    await waitForRows(page, 4);
    const queries: string[] = [];
    const previews = page.locator('#reads-list > li[data-link^="https://bsky.app/profile/"]');
    await page.route('**/api/bluesky', async (route: any) => {
      const q = route.request().postDataJSON().q;
      queries.push(q);
      const items = Array.from({ length: 5 }, (_, index) => {
        const link = 'https://bsky.app/profile/did:plc:abc/post/' + index;
        const text = q + ' update ' + index;
        return {
          source: 'Bluesky · Unverified', title: '@example.id · ' + text, link, date: new Date().toISOString(), summary: '',
          discussion: { author: 'example.id', text, accounts: 2,
            external: { url: 'https://example.org/' + index, title: text },
            posts: [{ author: 'example.id', link }, { author: 'another.id', link: link + 'b' }] },
        };
      });
      await route.fulfill({ json: { items } });
    });
    await page.fill('#search', 'Bandung');
    await page.waitForSelector('#search-info:has-text("Press Enter")');
    assert.equal(queries.length, 0);
    await page.press('#search', 'Enter');
    await previews.first().waitFor();
    assert.deepEqual(queries, ['Bandung']);
    assert.equal(await previews.count(), 5);
    assert.equal(await previews.first().locator('h3').innerText(), 'Bandung update 0');
    assert.match(await previews.first().innerText(), /Shared by 2 accounts/);
    assert.equal(await previews.first().locator('[data-summarise]').count(), 0);
    await page.setViewportSize({ width: 360, height: 740 });
    assert.ok(await page.locator('#reads-list').evaluate((list: HTMLElement) => list.scrollWidth <= list.clientWidth));
    await page.setViewportSize({ width: 1000, height: 900 });
    await previews.first().focus();
    await page.keyboard.press('s');
    assert.equal(await previews.first().locator('[data-save]').getAttribute('aria-pressed'), 'true');
    await page.keyboard.press('m');
    assert.equal(await previews.first().locator('[data-toggle]').getAttribute('aria-pressed'), 'true');
    await page.keyboard.press('j');
    assert.equal(await previews.nth(1).evaluate((row: HTMLElement) => document.activeElement === row), true);
    await page.fill('#search', '');
    await waitForRows(page, 4);
    for (const selector of ['[data-section="World"]', '[data-lane="environment"]', '[data-section="Climate and weather"]']) {
      await page.click('button' + selector);
      await page.fill('#search', 'Bandung');
      await page.press('#search', 'Enter');
      await page.waitForSelector('#search-info:has-text("Bluesky first")');
      assert.match(await previews.first().innerText(), /@example.id/);
      await page.fill('#search', '');
      await page.waitForSelector('#search-info:has-text("Bluesky first")', { state: 'hidden' });
    }
    await page.click('#category-chips button:has-text("Tech")');
    await page.click('button[data-category="AI and ML"]');
    await page.fill('#search', 'Quokka');
    await page.press('#search', 'Enter');
    await page.waitForSelector('#search-info:has-text("Bluesky first")');
    assert.match(await previews.first().innerText(), /@example.id/);
    assert.equal(await previews.count(), 5);
    assert.match(await rows(page).nth(4).innerText(), /@example.id/);
    assert.match(await rows(page).nth(5).innerText(), /Quokka/);
    assert.deepEqual(queries, ['Bandung', 'Bandung', 'Bandung', 'Bandung', 'Quokka']);
    await page.route('**/api/bluesky', (route: any) => route.fulfill({ status: 200, json: { items: [] } }));
    await page.press('#search', 'Enter');
    await page.waitForSelector('#search-info:has-text("No recent Bluesky matches")');
    assert.equal(await previews.count(), 0);
    assert.match(await rows(page).first().innerText(), /Quokka/);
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

  it('a curated feed outage leaves a direct News link and its actions working', async () => {
    const { page, context, problems } = await open('/?news=1&section=World', { readsStatus: 503 }, [/status of 503/]);
    await waitForRows(page, 2);
    assert.equal(await pressed(page, 'button[data-news]'), 'true');
    const url = new URL(page.url());
    assert.equal(url.searchParams.get('news'), '1');
    assert.equal(url.searchParams.get('section'), 'World');
    await page.click('#more');
    assert.equal(await page.locator('#mark-all').isEnabled(), true);
    await page.click('#category-chips button:has-text("Tech")');
    await page.getByText('Posts could not be loaded').waitFor();
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('a failed news request preserves the lane and filters in the address', async () => {
    const path = '/?news=1&lane=environment&story=In+progress&q=rain';
    const { page, context, problems } = await open(path, { newsStatus: 503 }, [/status of 503/]);
    await page.getByText('Environment could not be loaded').waitFor();
    assert.equal(new URL(page.url()).search, new URL(path, base).search);
    assert.equal(await pressed(page, 'button[data-lane="environment"]'), 'true');
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('supports keyboard tab navigation and restores focus when Sources closes', async () => {
    const { page, context, problems } = await open('/');
    await waitForRows(page, 20);
    await page.locator('#tab-all').focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.locator('#tab-read').getAttribute('aria-selected'), 'true');
    assert.equal(await page.locator('#tab-read').evaluate((tab: HTMLButtonElement) => tab === document.activeElement && tab.tabIndex === 0), true);
    assert.equal(await page.locator('#tab-all').getAttribute('tabindex'), '-1');
    await page.keyboard.press('End');
    assert.equal(await page.locator('#tab-saved').getAttribute('aria-selected'), 'true');
    await page.click('#more');
    await page.locator('#open-sources').focus();
    await page.keyboard.press('Enter');
    await page.locator('#sources-sheet').waitFor();
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.activeElement?.id === 'more');
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('keeps the personal source and My feeds topic on reload until subscriptions arrive', async () => {
    const { page, context, problems } = await open('/', { signedIn: true });
    const source = 'Personal Blog';
    const url = 'https://personal.example/feed';
    await page.route('**/api/feeds', async (route: any) => {
      await route.fulfill({ json: {
        feeds: [{ url, source, ok: true, count: 1 }],
        items: [{ source, title: 'Private selection', link: 'https://personal.example/article', date: new Date().toISOString(), summary: '' }],
      } });
    });
    await page.goto(base + '/?category=My+feeds&source=Personal+Blog');
    await waitForRows(page, 1);
    assert.deepEqual(await sourcesOf(page), ['Private selection']);
    assert.equal(new URL(page.url()).searchParams.get('source'), source);
    assert.equal(await pressed(page, 'button[data-category="My feeds"]'), 'true');
    await page.reload();
    await waitForRows(page, 1);
    assert.equal(new URL(page.url()).searchParams.get('category'), 'My feeds');
    assert.equal(new URL(page.url()).searchParams.get('source'), source);
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('keeps the personal filter when a feed request fails on reload', async () => {
    // Chromium reports the deliberately failed feed request as a console error.
    const { page, context, problems } = await open('/', { signedIn: true }, [
      /^console error: Failed to load resource: the server responded with a status of 503\b/,
    ]);
    const source = 'Personal Blog';
    const path = '/?category=My+feeds&source=Personal+Blog';
    let available = false;
    await page.route('**/api/feeds', async (route: any) => {
      if (!available) {
        await route.fulfill({ status: 503, json: { error: 'Unavailable' } });
        return;
      }
      await route.fulfill({ json: {
        feeds: [{ url: 'https://personal.example/feed', source, ok: true, count: 1 }],
        items: [{ source, title: 'Private selection', link: 'https://personal.example/article', date: new Date().toISOString(), summary: '' }],
      } });
    });
    await page.goto(base + path);
    await page.waitForFunction(() => document.getElementById('my-feeds-status')?.textContent?.includes('could not be loaded'));
    assert.equal(new URL(page.url()).searchParams.get('source'), source);
    assert.equal(new URL(page.url()).searchParams.get('category'), 'My feeds');
    available = true;
    await page.reload();
    await waitForRows(page, 1);
    assert.deepEqual(await sourcesOf(page), ['Private selection']);
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('Add feed explains when personal feeds are unavailable', async () => {
    const { page, context, problems } = await open('/', { authEnabled: false });
    await waitForRows(page, 20);
    await page.click('#more');
    await page.click('#open-feed');
    await page.getByText('Personal feeds are unavailable', { exact: false }).waitFor();
    assert.equal(await page.locator('#feed-form').isVisible(), false);
    await page.click('#sheet-close');
    await page.waitForFunction(() => document.activeElement?.id === 'more');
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

  it('mixes automatic posts without a search and respects modes and regions', async () => {
    const { page, context, problems } = await open('/');
    await waitForRows(page, 20);
    const link = 'https://bsky.app/profile/example.id/post/1';
    const item = { link, source: 'Bluesky · Unverified', title: 'New technology in Jakarta', summary: '',
      date: new Date().toISOString(), discussion: { author: 'example.id', text: 'New technology in Jakarta',
        accounts: 1, posts: [{ author: 'example.id', link }] } };
    let requests = 0;
    await page.route('**/api/social/feed*', (route: any) => {
      requests++;
      return route.fulfill({ json: { posts: [{ item, regions: ['id'], seed: 'technology' }] } });
    });
    await page.reload();
    await rows(page).first().getByText('@example.id').waitFor();
    await waitForRows(page, 20);
    await page.click('button[data-news]');
    await rows(page).first().getByText('@example.id').waitFor();
    await rows(page).nth(1).waitFor();
    await page.click('[data-story-mode="News"]');
    assert.doesNotMatch(await page.locator('#reads-list').innerText(), /@example.id/);
    await page.click('[data-story-mode="Social"]');
    await waitForRows(page, 1);
    assert.match(await page.locator('#reads-list').innerText(), /@example.id.*Unverified/s);
    await page.click('#region-label');
    await page.uncheck('#story-regions input[value="id"]');
    await waitForRows(page, 0);
    assert.equal(requests, 1);
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('discovers a social story before news coverage and saves region preferences', async () => {
    const { page, context, problems } = await open('/');
    const id = 'a'.repeat(24);
    const headline = 'Banjir Jakarta Selatan';
    const link = 'https://bsky.app/profile/example.id/post/1';
    await page.route('**/api/social/stories', (route: any) => route.fulfill({ json: { stories: [
      { id, headline, accounts: 6, discussions: 1, regions: ['id'], latest: Date.now(), links: [], trending: false, score: 1 },
    ] } }));
    await page.route('**/api/social/stories/' + id, (route: any) => route.fulfill({ json: { items: [
      { link, source: 'Bluesky · Unverified', title: headline, summary: '', date: new Date().toISOString(),
        discussion: { author: 'example.id', text: headline, accounts: 6, posts: [{ author: 'example.id', link }] } },
    ] } }));
    await waitForRows(page, 20);
    await page.click('button[data-news]');
    await page.click('[data-story-mode="Social"]');
    await page.locator('#news-stories button').filter({ hasText: headline }).click();
    await waitForRows(page, 1);
    assert.match(await page.locator('#reads-list').innerText(), /@example.id.*Unverified/s);
    assert.equal(await page.locator('#story-sum').isVisible(), false);
    await page.click('#region-label');
    await page.uncheck('#story-regions input[value="id"]');
    await page.locator('#news-note').getByText(/No qualifying/).waitFor();
    await page.reload();
    await page.waitForSelector('[data-story-mode="Social"][aria-pressed="true"]');
    assert.equal(await page.isChecked('#story-regions input[value="id"]'), false);
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('shows sampled discussion counts before selection without changing outlet momentum', async () => {
    const { page, context, problems } = await open('/', { stories: true });
    let requests = 0;
    await page.route('**/api/bluesky-card', async (route: any) => {
      requests++;
      assert.equal(route.request().postDataJSON().links.length, 2);
      await route.fulfill({ json: { accounts: 7, discussions: 4, trending: true, sampledAt: Date.now() } });
    });
    await waitForRows(page, 20);
    await page.click('button[data-news]');
    const card = page.locator('#news-stories li button').first();
    await card.getByText('🔥 Trending').waitFor();
    await page.locator('#news-stories button[data-news-rank="1"][data-social-rank="1"]').waitFor();
    await page.click('[data-story-mode="News"]');
    assert.equal(await card.getAttribute('data-social-rank'), null);
    await page.click('[data-story-mode="All"]');
    await card.getByText('🔥 Trending').waitFor();
    assert.match(await card.innerText(), /4 discussions · 7 accounts/);
    assert.match(await card.getAttribute('aria-label'), /2 outlets.*Discussed on Bluesky.*Trending/);
    assert.doesNotMatch(await card.innerText(), /Rising/);
    assert.equal(await card.getAttribute('aria-pressed'), 'false');
    assert.equal(requests, 1);
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('adds matching discussions only after opening a story and reuses them without changing coverage', async () => {
    const { page, context, problems } = await open('/', { stories: true, rising: true });
    let requests = 0;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    await page.route('**/api/bluesky', async (route: any) => {
      requests++;
      const { q } = route.request().postDataJSON();
      assert.match(q, /world headline/);
      await pending;
      const post = (text: string, id: string) => {
        const link = 'https://bsky.app/profile/example.id/post/' + id;
        return { link, title: text, source: 'Bluesky · Unverified', date: new Date(Date.now() - 5 * HOUR).toISOString(), summary: '',
          discussion: { author: 'example.id', text, accounts: 1, posts: [{ author: 'example.id', link }] } };
      };
      const hit = post('World headline discussion', '1');
      await route.fulfill({ json: { items: [hit, hit, post('World cup', '2')] } });
    });
    await waitForRows(page, 20);
    await page.click('button[data-news]');
    const card = page.locator('#news-stories li button').first();
    const before = await card.innerText();
    assert.match(before, /Rising/);
    assert.equal(requests, 0);
    await card.click();
    await page.waitForSelector('#news-state-text:has-text("Searching Bluesky")');
    await waitForRows(page, 3);
    release();
    await page.waitForSelector('#news-state-text:has-text("3 outlets · 1 Bluesky discussion · Unverified")');
    await waitForRows(page, 4);
    assert.match(await page.locator('#reads-list li').first().innerText(), /@example.id/);
    assert.equal(await card.innerText(), before);
    await card.click();
    await card.click();
    await waitForRows(page, 4);
    assert.equal(requests, 1);
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('a story that gained outlets in the last hours is marked Rising, with how many it gained, and comes first', async () => {
    const { page, context, problems } = await openStory({ rising: true });
    const card = page.locator('#news-stories li button').first();
    assert.match(await card.innerText(), /Rising/);
    assert.match(await card.innerText(), /\+3 outlets in the last 3 h · 3 in all/);
    assert.match(await page.locator('#news-note').innerText(), /1 rising/);
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('a story with two outlets and nothing before is not marked Rising', async () => {
    const { page, context, problems } = await openStory({});
    assert.doesNotMatch(await page.locator('#news-stories li button').first().innerText(), /Rising/);
    assert.doesNotMatch(await page.locator('#news-note').innerText(), /rising/);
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
