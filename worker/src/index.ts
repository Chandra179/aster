import sources from '../../src/data/sources.json';
import newsSources from '../../src/data/news-sources.json';
import { fetchFeedConditional, fetchWithRetry } from '../../src/lib/feeds.ts';
import { handleCallback, handleLogin, handleLogout } from './auth.ts';
import { handleGetState, handleMeWithState, handlePostState } from './state.ts';
import { readsFromAggregate, serveReadsJson } from './reads.ts';
import { handleFeeds, refreshUserFeed, USER_FEEDS_CRON } from './userfeeds.ts';
import { json, readOnlyMethod } from './http.ts';
import { aiOn, aiStatus, ensureTopics, makeClassifier } from './ai-classify.ts';
import { HEAD_KEY, RSS_ITEMS, renderRss, runIngest, type Env, type Reads } from './ingest.ts';
import { newestFirst } from './store.ts';
import { allowedHosts, handleSummary } from './summary.ts';
import { evaluate, type Label } from './ai-eval.ts';
import { NEWS_CRON, runNews, serveNews } from './news.ts';
import { runVectors, serveVectors, VECTORS_CRON } from './vectors.ts';
import labels from '../eval/labels.json';

const CACHE = 'public, max-age=300';
const summaryHosts = allowedHosts(sources);
// Public endpoints that only read. They are served from the edge copy when there is one, so other methods are refused up front.
const READ_ONLY = new Set(['/reads.json', '/reads-head.json', '/reads.xml', '/api/ai-status', '/api/ai-eval', '/api/vectors', '/api/news', '/api/news-vectors', '/api/news-status']);

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const { pathname } = new URL(request.url);

    if (READ_ONLY.has(pathname)) {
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

    if (pathname === '/reads.xml') {
      // The feed is the newest posts of the head copy, so nothing but that small list is read.
      let text = await env.FEEDS.get(HEAD_KEY);
      if (!text) {
        text = await readsFromAggregate(env, sources, 'head');
        if (!text && (await runIngest(env, sources).catch(() => null))) text = await env.FEEDS.get(HEAD_KEY);
      }
      if (!text) {
        return new Response('Feed not ready yet. Try again in a few minutes.', {
          status: 503,
          headers: { 'retry-after': '300' },
        });
      }
      const newest = (JSON.parse(text) as Reads).items.sort(newestFirst).slice(0, RSS_ITEMS);
      return new Response(renderRss(newest, env.SITE_URL, new Date()), {
        headers: { 'content-type': 'application/rss+xml; charset=utf-8', 'cache-control': CACHE },
      });
    }

    if (pathname === '/api/me') return handleMeWithState(request, env);
    if (pathname === '/auth/login') return handleLogin(request, env);
    if (pathname === '/auth/callback') return handleCallback(request, env);
    if (pathname === '/auth/logout') return handleLogout(request, env);
    if (pathname === '/api/state') {
      if (request.method === 'GET') return handleGetState(request, env);
      if (request.method === 'POST') return handlePostState(request, env);
      return json({ error: 'Method not allowed' }, 405, { allow: 'GET, POST' });
    }

    if (pathname === '/api/summary') {
      if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405, { allow: 'POST' });
      return handleSummary(request, env, summaryHosts);
    }

    if (pathname === '/api/ai-status') return Response.json(await aiStatus(env), { headers: { 'cache-control': 'no-store' } });

    // Temporary: scores the topic method on the hand-labelled posts. Spends a few thousand AI tokens, so it is cached for
    // ten minutes and only exists while AI_EVAL is "on".
    if (pathname === '/api/ai-eval' && env.AI_EVAL === 'on' && aiOn(env)) {
      const topics = new Map(sources.flatMap((s) => (s.category ? [[s.name, s.category] as [string, string]] : [])));
      const body = await evaluate(env, labels as Label[], topics);
      return Response.json(body, { headers: { 'cache-control': 'private, max-age=600' } });
    }

    // The embeddings the page groups posts by (src/lib/stories.ts).
    if (pathname === '/api/vectors') return serveVectors(request, env, ctx);

    // General news for the News view: the last 48 hours of posts, and their embeddings (worker/src/news.ts).
    if (pathname === '/api/news') return serveNews(request, env, ctx, 'posts');
    if (pathname === '/api/news-vectors') return serveNews(request, env, ctx, 'vectors');
    if (pathname === '/api/news-status') return serveNews(request, env, ctx, 'status');

    if (pathname === '/api/feeds') return handleFeeds(request, env);

    // Everything else is the static Astro site.
    return env.ASSETS.fetch(request);
  },

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    // The four crons are separate invocations so each gets its own CPU budget.
    if (controller.cron === NEWS_CRON) {
      ctx.waitUntil(runNews(env, newsSources));
      return;
    }
    if (controller.cron === USER_FEEDS_CRON) {
      ctx.waitUntil(refreshUserFeed(env));
      return;
    }
    if (controller.cron === VECTORS_CRON) {
      ctx.waitUntil(runVectors(env));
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
