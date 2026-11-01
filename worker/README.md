# Reads Worker

Serves `/reads.xml`, `/reads.json` and `/reads-head.json`, and runs a Cron Trigger every 5 minutes that
refreshes the one most overdue feed per run (three more crons are described further down), and keeps an archive of posts (50 per source; the page lists the newest 30 of each). A feed is cached in KV for a time based on how often it posts (a quarter of the usual gap between its posts, between 2 and 24 hours, and 6 hours after a read that found new posts); one that failed is
retried after an hour. A feed that supports it is asked with `If-None-Match` / `If-Modified-Since`, and an unchanged feed (304) costs no download. Transient errors (network, timeout, 408, 5xx) are retried inside the run
5 times with exponential backoff (5, 10, 20, 40, 80 s). A 429 is not retried: the source waits the 6 hour cache time, or the site's `Retry-After` if that is longer (up to a day). Everything else is served from `dist/` as static assets.

## Deploy (Cloudflare free plan)

1. Create the KV namespace and paste its id into `wrangler.jsonc` (`kv_namespaces[0].id`):

   ```sh
   npx wrangler kv namespace create FEEDS
   ```

2. Set `SITE_URL` in `wrangler.jsonc` to your real domain.
3. Deploy from Cloudflare (Workers Builds), so nothing needs to run on your machine:
   - In the dashboard open Workers & Pages, then `engineering-blog`, then Settings, then Builds, and connect the GitHub repo and the `main` branch.
   - Build command: `npm ci && npm test && npm run build` (the Worker serves `dist/`, so the site is built first).
   - Deploy command: `npx wrangler deploy -c worker/wrangler.jsonc`. Leave the root directory as the repo root.
   - The Worker name in the dashboard must match `"name": "engineering-blog"` in `wrangler.jsonc`.
   - Under Builds, Variables and secrets, add the build variable `NODE_VERSION` = `22.23.4` (Astro 7 needs 22.23.4 or newer; the SQL tests need `node:sqlite`, which is in Node 22). No extra API token is needed: Workers Builds creates its own.
   - Every push to `main` then builds and deploys (check Deployments, Builds if one does not start). To deploy by hand instead, run `make deploy`.

   Settings stay in `wrangler.jsonc`: a deploy overwrites the Worker's bindings and variables with the file, so the KV id and `SITE_URL` live in the repo (neither is a secret). Real secrets go in with `npx wrangler secret put NAME`, never in `vars`.
4. Check the first scheduled run in the Cloudflare dashboard (Workers, then this Worker, then Logs),
   or open `/reads.json` after about 5 minutes. All sources are filled after about (sources x 5) minutes.

## Sign in with Google (optional)

Signed-in readers keep their read/unread posts across devices. It stays off, and the sign-in button stays
hidden, until the database, client id and secret below all exist. Anonymous reading always keeps working
and uses the browser's localStorage.

How it works: `/auth/login` sends the browser to Google (OAuth 2.0 code flow with PKCE), `/auth/callback`
exchanges the code and starts a server-side session (an HttpOnly cookie; only its SHA-256 is stored),
`/api/me` says who is signed in, and `/api/state` reads and saves read posts in a D1 (SQLite) database.
Tables are in `migrations/`. Only Google's user id, name and picture are stored, never the email.

1. Google Cloud Console, APIs & Services, Credentials: create an OAuth client ID of type **Web application**.
   Authorized redirect URIs: `https://aster.chan179.com/auth/callback` and, for local testing,
   `http://127.0.0.1:8787/auth/callback`. On the consent screen only `openid` and `profile` are needed.
2. Create the database and paste the printed `database_id` into the `d1_databases` block in
   `wrangler.jsonc` (this repository's block holds the author's id, so replace it):

   ```sh
   npx wrangler d1 create engineering-blog
   ```

3. Add the client id to `vars` in `wrangler.jsonc` (`"GOOGLE_CLIENT_ID": "...apps.googleusercontent.com"`). It is public.
4. Store the client secret. In the Cloudflare dashboard (Worker, Settings, Variables and Secrets) or with
   `npx wrangler secret put GOOGLE_CLIENT_SECRET`. Never put it in `wrangler.jsonc`.
5. Create the tables, once per database and again whenever a file is added to `migrations/`:

   ```sh
   npx wrangler d1 migrations apply engineering-blog --remote -c worker/wrangler.jsonc
   ```

   With Workers Builds, make the deploy command
   `npx wrangler d1 migrations apply engineering-blog --remote -c worker/wrangler.jsonc && npx wrangler deploy -c worker/wrangler.jsonc`
   so new migrations apply on every push.

Local testing: put `GOOGLE_CLIENT_ID=...` and `GOOGLE_CLIENT_SECRET=...` in a `.dev.vars` file next to
`wrangler.jsonc` (it is gitignored), run `npx wrangler d1 migrations apply engineering-blog --local -c worker/wrangler.jsonc`,
then `make local` and open `http://127.0.0.1:8787` (use `127.0.0.1`, the host registered with Google).
Also add `SITE_ORIGIN=http://127.0.0.1:8787` to `.dev.vars`: in production `SITE_ORIGIN` (in `wrangler.jsonc` vars) pins the
OAuth redirect URI to `https://aster.chan179.com/auth/callback` instead of trusting the request's host.

Hardening to do in the Cloudflare dashboard: add a rate-limiting rule for the path `/auth/*` (Security, WAF, Rate limiting
rules; for example 20 requests per 10 seconds per IP, action Block), so nobody can hammer the Google token exchange.
Add a second rule for `POST /api/feeds` (for example 10 requests per minute per IP): each add can make the Worker fetch a
new address, and the 20-feed cap only counts feeds currently followed.

Feeds users add themselves (`My feeds` in the filter sheet) are per user: `subscriptions` (private, at most 20 per user)
and `feeds` (shared fetch state, one row per URL) come from `migrations/0003_user_feeds.sql`, so run the migrations command
again. The posts are cached in KV under `userfeed:<hash>`. Only plain public `https://` addresses are accepted (no IP
addresses, ports, credentials or internal names, and every redirect is re-checked), responses over 1 MB are refused, and
the second cron (`2-59/5 * * * *`) refreshes the one most overdue followed feed per run: every 3 hours, backing off up to
a day when a feed keeps failing. A feed nobody follows any more is deleted. Only the first 100 KB of a feed is read for posts, and each
attempt is noted in D1 before the fetch, so a feed that crashes the run (out of CPU) backs off like a failing one instead of being picked again every time.
Each new address is fetched and stored in KV, so an account may start at most `FEED_ADDS_PER_USER_DAY` (30) such fetches a UTC day and the
whole site `FEED_ADDS_SITE_DAY` (150), counted in `feed_usage` (`migrations/0006_feed_usage.sql`: run the migrations command
again). Both can be changed with variables of the same name. Following a feed that is already stored and fresh costs nothing.

Saved posts (`Saved` tab) use `article_state.archived_at` plus a small `{ source, title, date }` snapshot, added by
`migrations/0002_saved.sql`; run the migrations command again after pulling this. AI summaries, shared by everyone, are in
`summaries` (see the last section).

## Local test

```sh
npm run build
npx wrangler dev -c worker/wrangler.jsonc --local
curl "http://127.0.0.1:8787/cdn-cgi/handler/scheduled?cron=*/5+*+*+*+*"
curl http://127.0.0.1:8787/reads.json
```

## Limits to keep in mind

- Free plan: 10 ms of CPU per invocation, so one feed per cron run (`SOURCES_PER_RUN` in `worker/src/ingest.ts`).
- Runs with nothing due write nothing to KV.
- Free plan: 1,000 KV writes per day, shared by the ingest and user-feed crons (news uses D1, and the vectors cron is not scheduled). A run of the main cron that reads a source writes 2 values
  (the attempt note and `aggregate`) and 2 more (`reads-json`, `reads-head`) when what the page shows changed. The user-feed
  cron writes one per refresh (and the vectors cron, if you turn it on, one per run that embeds or drops something). Check the real count in the KV
  metrics of the dashboard.
- Not scheduled (off since nothing reads it; add `1-59/10 * * * *` to `wrangler.jsonc` to turn it on): the `VECTORS_CRON` job embeds recent posts into KV `vec:v2` for Trending by meaning, served at
  `GET /api/vectors`. It needs `AI_CLASSIFY` set to `"on"`. Each run reads only 12 of the sources (chosen from the clock), so
  a lap over all of them takes about 40 minutes and the first fill about two laps. The page falls back to counting title
  words until 80% of the week's posts have a vector. Free accounts allow 5 Cron Triggers.
- Third cron (`*/2 * * * *`, `NEWS_CRON`): reads one general news feed per run into the D1 tables `news_feeds` and `news_posts`
  (migration `0005_news.sql`: `wrangler d1 migrations apply`, which `make deploy` runs) and embeds its new posts, for the News view
  (`GET /api/news`, `/api/news-vectors`, `/api/news-status`). It needs `DB`, the AI binding and `AI_CLASSIFY` set to `"on"`; without
  them the News chip does not appear. The first fill takes about 50 minutes (24 feeds). Grouping settings are tuned after a few days of
  data (`docs/news-trending-design.md`). Check Workers Logs for `exceededCpu` after the first runs.
  Its embedding has a daily ceiling of 400,000 estimated tokens (`ai_usage`) and retries a failed post on its own, which needs
  `migrations/0007_embed_guard.sql`: run the migrations command again, or the embedding step logs a database error and News gets no
  vectors. The vectors cron, if turned on, has the same ceiling and retry rule, kept in the header of `vec:v2` (no migration).

## AI summaries

The Summarise button on a post calls `POST /api/summary` (`worker/src/summary.ts`). It is for signed-in readers, needs the
database (migration `0004_summaries.sql`) and the Workers AI binding, and is on while `SUMMARY` is `"on"` in
`wrangler.jsonc`. The Worker fetches the post page (only on the hosts of the sources in `src/data/sources.json`),
sends up to 12,000 characters (the start and end of a longer article) to `SUMMARY_MODEL` with the post's title and description (read from the stored
posts, not from the request, which carries only the link); a link that is not a stored post is refused before anything is fetched, and keeps the 3 bullets in D1, so a post is summarised once. Each UTC
day it makes at most `SUMMARY_PER_USER_DAY` (20 in wrangler.jsonc, 10 if unset) summaries per reader and `SUMMARY_SITE_DAY` (300) in total, so the free
10,000-neuron allowance is shared safely with the topic stage. Cached summaries are always free to read.
To remove a summary you do not trust, delete its row; the next request makes a new one from the stored post:
`npx wrangler d1 execute engineering-blog --remote -c worker/wrangler.jsonc --command "DELETE FROM summaries WHERE link = '<the post link>'"`.
To look first: `SELECT link, created_at, bullets FROM summaries ORDER BY created_at DESC LIMIT 50`. Summaries made before the title and
description came from the stored post (commit `ce33361`) could have been steered by the reader who asked, so
`migrations/0008_purge_old_summaries.sql` deletes every stored summary (run the migrations command; each summary is made again on
demand, within the daily limits). A post that has dropped out of the list cannot be summarised again, so its summary is gone for good.
A unit of the allowance is taken just before the model runs and given back only if the model errors, so a request that ends
with no summary (the page text is not the article, or the reply is not bullets) still counts; an unreadable page does not.
