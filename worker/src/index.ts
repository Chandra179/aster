import sources from '../../src/data/sources.json';
import { fetchWithRetry } from '../../src/lib/feeds.ts';
import { KEY, runIngest, type Env, type StoredState } from './ingest.ts';

const CACHE = 'public, max-age=300';

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);

    if (pathname === '/reads.xml' || pathname === '/reads.json') {
      let state = await env.FEEDS.get<StoredState>(KEY, 'json');
      if (!state) {
        // First request after a fresh deploy: ingest one source now instead of waiting for the cron.
        state = await runIngest(env, sources).catch(() => null);
      }
      if (!state) {
        return new Response('Feed not ready yet. Try again in a few minutes.', {
          status: 503,
          headers: { 'retry-after': '300' },
        });
      }
      if (pathname === '/reads.xml') {
        return new Response(state.rss, {
          headers: { 'content-type': 'application/rss+xml; charset=utf-8', 'cache-control': CACHE },
        });
      }
      return Response.json(state.reads, { headers: { 'cache-control': CACHE } });
    }

    // Everything else is the static Astro site.
    return env.ASSETS.fetch(request);
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    // Only the cron path retries: it can wait minutes, a visitor's request cannot.
    ctx.waitUntil(runIngest(env, sources, (s) => fetchWithRetry(s)));
  },
} satisfies ExportedHandler<Env>;
