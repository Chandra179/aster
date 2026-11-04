import sources from '../../src/data/sources.json';
import newsFeeds from '../../src/data/news-sources.json';
import envFeeds from '../../src/data/environment-sources.json';
import inventionFeeds from '../../src/data/invention-sources.json';
import type { NewsSource } from '../../src/lib/news.ts';
import { fetchFeedConditional, fetchWithRetry } from '../../src/lib/feeds.ts';
import { handleCallback, handleLogin, handleLogout } from './auth.ts';
import { handleGetState, handleMeWithState, handlePostState } from './state.ts';
import { BLOG_FEED_PREFIX, TOPIC_FEED_PREFIX } from '../../src/lib/feed-slug.ts';
import { serveFilteredRss, serveReadsJson, serveRss } from './reads.ts';
import { handleFeeds, refreshUserFeed, USER_FEEDS_CRON } from './userfeeds.ts';
import { viaEdge } from './edge.ts';
import { json, readOnlyMethod } from './http.ts';
import { aiOn, aiStatus, ensureTopics, makeClassifier } from './ai-classify.ts';
import { runIngest, type Env } from './ingest.ts';
import { handleStorySummary } from './story-summary.ts';
import { allowedHosts, handleSummary } from './summary.ts';
import { evaluate, type Label } from './ai-eval.ts';
import { handleBriefing } from './briefing.ts';
import { DIGEST_PREFIX, handleDigest, serveDigest } from './digest.ts';
import { LANE_FEED_PATHS, NEWS_CRON, runNews, serveLaneRss, serveNews } from './news.ts';
import labels from '../eval/labels.json';

const CACHE = 'public, max-age=300';
// News and Environment feeds are read by one cron, one at a time; a feed's lane says which view its posts belong to.
const newsSources: NewsSource[] = [...newsFeeds.map((f) => ({ ...f, lane: 'news' as const })), ...(envFeeds as NewsSource[]).map((f) => ({ ...f, lane: 'environment' as const })), ...(inventionFeeds as NewsSource[]).map((f) => ({ ...f, lane: 'invention' as const }))];
// Blog, News and Environment sites: Summarise may fetch a post from any of them.
const summaryHosts = allowedHosts([...sources, ...newsFeeds, ...envFeeds, ...inventionFeeds]);
// Public endpoints that only read. They are served from the edge copy when there is one, so other methods are refused up front.
const READ_ONLY = new Set(['/reads.json', '/reads-head.json', '/reads.xml', '/api/ai-status', '/api/ai-eval', '/api/news', '/api/news-vectors', '/api/news-status', ...Object.keys(LANE_FEED_PATHS)]);

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const { pathname } = new URL(request.url);

    if (READ_ONLY.has(pathname) || (pathname.startsWith(DIGEST_PREFIX) && pathname.endsWith('.xml')) || ((pathname.startsWith(TOPIC_FEED_PREFIX) || pathname.startsWith(BLOG_FEED_PREFIX)) && pathname.endsWith('.xml'))) {
      const refused = readOnlyMethod(request);
      if (refused) return refused;
    }

    if (pathname === '/reads.json' || pathname === '/reads-head.json') {
      const kind = pathname === '/reads.json' ? 'full' : 'head';
      const res = await serveReadsJson(request, env, ctx, undefined, kind, sources);
      if (res) return res;
      // First request after a fresh deploy: ingest one source now instead of waiting for the cron.
      if (!(await runIngest(env, sources).catch(() => null))) {
        return new Response('Feed not ready yet. Try again in a few minutes.', { status: 503, headers: { 'retry-after': '300' } });
      }
      return (await serveReadsJson(request, env, ctx, undefined, kind, sources))!;
    }

    if (pathname === '/reads.xml') return serveRss(request, env, ctx, sources);
    if ((pathname.startsWith(TOPIC_FEED_PREFIX) || pathname.startsWith(BLOG_FEED_PREFIX)) && pathname.endsWith('.xml')) return serveFilteredRss(request, env, ctx, sources);
    if (pathname.startsWith(DIGEST_PREFIX) && pathname.endsWith('.xml')) return serveDigest(request, env, ctx, sources);
    if (pathname in LANE_FEED_PATHS) return serveLaneRss(request, env, ctx, LANE_FEED_PATHS[pathname]!);

    if (pathname === '/api/me') return handleMeWithState(request, env);
    if (pathname === '/auth/login') return handleLogin(request, env);
    if (pathname === '/auth/callback') return handleCallback(request, env);
    if (pathname === '/auth/logout') return handleLogout(request, env);
    if (pathname === '/api/digest') return handleDigest(request, env);
    if (pathname === '/api/briefing') return handleBriefing(request, env, sources);
    if (pathname === '/api/state') {
      if (request.method === 'GET') return handleGetState(request, env);
      if (request.method === 'POST') return handlePostState(request, env);
      return json({ error: 'Method not allowed' }, 405, { allow: 'GET, POST' });
    }

    if (pathname === '/api/summary') {
      if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405, { allow: 'POST' });
      return handleSummary(request, env, summaryHosts);
    }


    // One summary for a whole News or Environment story (worker/src/story-summary.ts).
    if (pathname === '/api/story-summary') {
      if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405, { allow: 'POST' });
      return handleStorySummary(request, env);
    }

    // A minute at the edge: it reads KV, and anyone may ask.
    if (pathname === '/api/ai-status') {
      return (await viaEdge(request, ctx, undefined, async () => Response.json(await aiStatus(env), { headers: { 'cache-control': 'public, max-age=60' } })))!;
    }

    // Temporary: scores the topic method on the hand-labelled posts. Spends a few thousand AI tokens, so the answer is kept at
    // the edge for ten minutes (a repeat request, with or without a query string, costs nothing) and it only exists while
    // AI_EVAL is "on".
    if (pathname === '/api/ai-eval' && env.AI_EVAL === 'on' && aiOn(env)) {
      return (await viaEdge(request, ctx, undefined, async () => {
        const topics = new Map(sources.flatMap((s) => (s.category ? [[s.name, s.category] as [string, string]] : [])));
        return Response.json(await evaluate(env, labels as Label[], topics), { headers: { 'cache-control': 'public, max-age=600' } });
      }))!;
    }

    // General news for the News view: the last 48 hours of posts, and their embeddings (worker/src/news.ts).
    if (pathname === '/api/news') return serveNews(request, env, ctx, 'posts');
    if (pathname === '/api/news-vectors') return serveNews(request, env, ctx, 'vectors');
    if (pathname === '/api/news-status') return serveNews(request, env, ctx, 'status');

    if (pathname === '/api/feeds') return handleFeeds(request, env);

    // Everything else is the static Astro site.
    return env.ASSETS.fetch(request);
  },

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    // The three crons are separate invocations so each gets its own CPU budget.
    if (controller.cron === NEWS_CRON) {
      ctx.waitUntil(runNews(env, newsSources));
      return;
    }
    if (controller.cron === USER_FEEDS_CRON) {
      ctx.waitUntil(refreshUserFeed(env));
      return;
    }
    // Only the cron path retries: it can wait minutes, a visitor's request cannot.
    ctx.waitUntil(
      (async () => {
        const state = await runIngest(env, sources, (s, previous) => fetchWithRetry(s, {}, (src) => fetchFeedConditional(src, previous)), new Date(), aiOn(env) ? makeClassifier(env, new Map(sources.flatMap((s) => (s.category ? [[s.name, s.category] as [string, string]] : [])))) : undefined);
        // Builds the AI stage's topic centres from posts the rules were sure about, once enough exist.
        await ensureTopics(env, state.posts).catch(() => null);
      })(),
    );
  },
} satisfies ExportedHandler<Env>;
