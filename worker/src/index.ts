import { collect, serveSocial } from './social/discovery.ts';
import { refreshCards, serveCard } from './social/bluesky-cards.ts';
import { searchBluesky } from './social/bluesky.ts';
import sources from '../../src/data/sources.json' with { type: 'json' };
import { newsSources } from '../../src/lib/news/news-sources.ts';
import { fetchFeedConditional, fetchWithRetry } from '../../src/lib/feeds/feeds.ts';
import { handleCallback, handleLogin, handleLogout } from './account/auth.ts';
import { handleGetState, handleMeWithState, handlePostState } from './account/state.ts';
import { BLOG_FEED_PREFIX, TOPIC_FEED_PREFIX } from '../../src/lib/feeds/feed-slug.ts';
import { serveFilteredRss, serveReadsJson, serveRss } from './feeds/reads.ts';
import { handleFeeds, refreshUserFeed } from './feeds/userfeeds.ts';
import { viaEdge } from './platform/edge.ts';
import { json, readOnlyMethod } from './platform/http.ts';
import { aiOn, aiStatus, ensureTopics, makeClassifier } from './ai/ai-classify.ts';
import type { Env } from './env.ts';
import { runIngest } from './feeds/ingest.ts';
import { handleStorySummary } from './summaries/story-summary.ts';
import { allowedHosts } from '../../src/lib/sources/summary-hosts.ts';
import { handleSummary } from './summaries/summary.ts';
import { evaluate, type Label } from './ai/ai-eval.ts';
import { LANE_FEED_PATHS, runNews, serveLaneRss, serveNews } from './news/news.ts';
import { scheduledJob } from './schedule.ts';
import labels from '../eval/labels.json' with { type: 'json' };

const summaryHosts = allowedHosts([...sources, ...newsSources]);
// Public endpoints that only read. They are served from the edge copy when there is one, so other methods are refused up front.
const READ_ONLY = new Set(['/reads.json', '/reads-head.json', '/reads.xml', '/api/ai-status', '/api/ai-eval', '/api/news', '/api/news-vectors', '/api/news-status', ...Object.keys(LANE_FEED_PATHS)]);

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith('/api/social/')) return serveSocial(request, env, ctx);
    if (pathname === '/api/bluesky-card') return serveCard(request, env);
    if (pathname === '/api/bluesky') return searchBluesky(request, env.BLUESKY_LIMIT);

    if (READ_ONLY.has(pathname) || ((pathname.startsWith(TOPIC_FEED_PREFIX) || pathname.startsWith(BLOG_FEED_PREFIX)) && pathname.endsWith('.xml'))) {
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
    if (pathname in LANE_FEED_PATHS) return serveLaneRss(request, env, ctx, LANE_FEED_PATHS[pathname]!);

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


    // One summary for a whole News or Environment story (worker/src/summaries/story-summary.ts).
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

    // General news for the News view: the last 48 hours of posts, and their embeddings (worker/src/news/news.ts).
    if (pathname === '/api/news') return serveNews(request, env, ctx, 'posts');
    if (pathname === '/api/news-vectors') return serveNews(request, env, ctx, 'vectors');
    if (pathname === '/api/news-status') return serveNews(request, env, ctx, 'status');

    if (pathname === '/api/feeds') return handleFeeds(request, env);

    // Everything else is the static Astro site.
    return env.ASSETS.fetch(request);
  },

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    // Run one job per invocation to give it the full CPU budget.
    const job = scheduledJob(controller.cron, controller.scheduledTime);
    if (job === 'discovery') {
      if (env.DB && env.BLUESKY_LIMIT) ctx.waitUntil(collect(env, controller.scheduledTime));
      return;
    }
    if (job === 'cards') {
      if (env.DB && env.BLUESKY_LIMIT) ctx.waitUntil(refreshCards(env.DB));
      return;
    }
    if (job === 'news') {
      ctx.waitUntil(runNews(env, newsSources));
      return;
    }
    if (job === 'user') {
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
