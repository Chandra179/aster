# Reads Worker

Serves `/reads.xml`, `/reads.json` and `/reads-head.json` (and one RSS feed per News lane, `/reads/news.xml`, `/reads/environment.xml`, plus `/reads/topic/<topic>.xml` and `/reads/blog/<blog>.xml` for one topic or blog), and runs a Cron Trigger every 5 minutes that
refreshes the one most overdue feed per run, and keeps an archive of posts (50 per source; the page lists the newest 30 of each). A feed is cached in KV for a time based on how often it posts (a quarter of the usual gap between its posts, between 2 and 24 hours, and 6 hours after a read that found new posts); one that failed is
retried after an hour. A feed that supports it is asked with `If-None-Match` / `If-Modified-Since`, and an unchanged feed (304) costs no download. Transient errors (network, timeout, 408, 5xx) are retried inside the run
5 times with exponential backoff (5, 10, 20, 40, 80 s). A 429 or 503 with a longer `Retry-After` waits for the scheduler, up to a day. The normal scheduled delay is 6 hours for a 429 and 1 hour for a 503. Everything else is served from `dist/` as static assets.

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
   - Aster uses three cron triggers. A Workers Free account allows five in total, so other Workers on the account can use up to two triggers alongside Aster.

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
the shared feed trigger refreshes the one most overdue followed feed at minutes 2, 7, 12, and so on. Curated feed refreshes run separately at minutes 0, 5, 10, and so on. Each followed feed refreshes every 3 hours, backing off up to
a day when a feed keeps failing. A feed nobody follows any more is deleted. Only the first 100 KB of a feed is read for posts, and each
attempt is noted in D1 before the fetch, so a feed that crashes the run (out of CPU) backs off like a failing one instead of being picked again every time.
Each new address is fetched and stored in KV, so an account may start at most `FEED_ADDS_PER_USER_DAY` (30) such fetches a UTC day and the
whole site `FEED_ADDS_SITE_DAY` (150), counted in `feed_usage` (`migrations/0006_feed_usage.sql`: run the migrations command
again). Both can be changed with variables of the same name. Following a feed that is already stored and fresh costs nothing.

Saved posts (`Saved` tab) use `article_state.archived_at` plus a small `{ source, title, date }` snapshot, added by
`migrations/0002_saved.sql`; run the migrations command again after pulling this. AI summaries, shared by everyone, are in
`summaries` (see the last section).

## Local test

### Run locally

```sh
npm run build
npx wrangler dev -c worker/wrangler.jsonc --local
curl --fail --get --data-urlencode 'cron=*/5 * * * *' http://127.0.0.1:8787/cdn-cgi/local/scheduled
curl http://127.0.0.1:8787/reads.json
```

## Limits to keep in mind

- Free plan: 10 ms of CPU per invocation, so one feed per cron run (`SOURCES_PER_RUN` in `worker/src/feeds/ingest.ts`).
- Runs with nothing due write nothing to KV.
- Free plan: 1,000 KV writes per day, shared by the ingest and user-feed crons (news uses D1). A run of the main cron that reads a source writes 2 values
  (the attempt note and `aggregate`) and 2 more (`reads-json`, `reads-head`) when what the page shows changed. The user-feed
  cron writes one per refresh. Check the real count in the KV
  metrics of the dashboard.
- News on even UTC minutes (shared `0-59 * * * *` trigger): reads one general news feed per run into the D1 tables `news_feeds` and `news_posts`
  (migration `0005_news.sql`: `wrangler d1 migrations apply`, which `make deploy` runs) and embeds its new posts, for the News view
  (`GET /api/news`, `/api/news-vectors`, `/api/news-status`). It needs `DB`, the AI binding and `AI_CLASSIFY` set to `"on"`; without
  them the News chip does not appear. The first fill takes about 50 minutes (24 feeds). Grouping settings are tuned after a few days of
  data (`docs/news-trending-design.md`). Check Workers Logs for `exceededCpu` after the first runs.
  Its embedding has a daily ceiling of 400,000 estimated tokens (`ai_usage`) and retries a failed post on its own, which needs
  `migrations/0007_embed_guard.sql`: run the migrations command again, or the embedding step logs a database error and News gets no
  vectors.

## AI summaries

The Summarise button on a post calls `POST /api/summary` (`worker/src/summaries/summary.ts`). It is for signed-in readers, needs the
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

Story summaries (the Summarise button in the News and Environment story bar, `POST /api/story-summary`, `worker/src/summaries/story-summary.ts`) need
`migrations/0010_story_summaries.sql` (run the migrations command, or the button answers with an error), and are on with the same `SUMMARY`
setting and the same Workers AI binding. They are signed-in only, count against the same daily limits as a post summary, and
read only what News stored (no pages are fetched). To remove one you do not trust:
`npx wrangler d1 execute engineering-blog --remote -c worker/wrangler.jsonc --command "DELETE FROM story_summaries"` (rows go after 3 days anyway).

### Optional Bluesky search

Across Tech, News, Environment and their tags, typing searches local articles. Tags filter local articles
while Bluesky matches appear first for the submitted words alone. Saved and source-filtered views
stay local. Pressing Enter on a valid query in other views also sends the words
to Bluesky via Aster's `POST /api/bluesky` with JSON `{"q":"Bandung"}`. A shared search URL never
automatically submits the typed query. As before, Aster's page URL includes the local search term.
The Worker accepts at most eight plain words, 100 characters and 512 bytes of JSON. It normalizes Unicode
and whitespace, fixes the upstream destination and search parameters, and uses the Cloudflare
`BLUESKY_LIMIT` binding (12 requests per IP per minute per location). Missing binding disables remote search.

Each submission requests the latest 25 matches from the past day without a language restriction.
The Worker uses supplied card titles and link targets without fetching publisher pages. It drops empty
link-only results, groups shares of an identical destination (ignoring fragments), and counts unique DIDs
in this sample. The response keeps the original item fields and adds discussion metadata with the
author, cleaned text, optional external URL and title, account count and original post links.
Aster lists up to ten Bluesky matches first in the same paginated list as articles. Save and read actions
use the newest post in each group. The Worker does not store searches. Explicit saves still use Aster's normal saved-post behavior.

Opening a Top Story (including a shared story link) automatically looks up two or three public headline
terms, favoring words shared by its articles. Matching discussions require at least two terms in the
post or preview title. Successful story results, including empty lists, are reused in page memory for
ten minutes. Only articles count toward coverage, Rising and summaries.

Top Story cards request activity from `POST /api/bluesky-card` with up to 12 public article links.
The Worker derives the search from D1 titles and samples up to 25 recent posts. Discussed means at
least one matching discussion. The count groups identical article destinations and counts distinct
authors separately by DID. Trending needs at least five distinct authors in the last hour and twice
the preceding hour's count. A capped result needs overlapping samples covering both hours
to earn Trending or a growth bonus. Migration 0019 (also created on demand) keeps up to 500
timestamps and per-query hashed account and discussion identifiers per search in
`bluesky_history`. Each refresh keeps events inside two comparison windows. The cron removes
inactive samples after two windows. A gap resets the comparison.
The open story lists up to ten discussions, so card totals can be higher.

The card refresh trigger (`* * * * *`) refreshes up to two due searches each minute. The first request
warms the cache. D1 table `bluesky_cards` is created on demand, stores only public terms,
timestamps and aggregate counts, and expires entries after an hour without readers. Fresh results
last ten minutes. A failed lookup can reuse the previous sample for ten more minutes.
No new secret or manual migration is needed. Anonymous search depends on the provider. If unavailable, local
results remain usable. No Bluesky credentials are configured.


### Top Stories ranking

Edit `src/data/social.json` and redeploy the site and Worker together. Under `ranking`,
`weighted-rrf` scores news candidates in All using one-based ranks. Missing ranks contribute zero.

    newsWeight / (rankConstant + newsRank) + socialWeight / (rankConstant + socialRank)

Defaults are 0.65, 0.35 and 5 respectively. Use nonnegative weights and a positive constant.
`news-first` restores the previous order. Coverage always uses the existing news order including
Rising. Discussions sorts regional topics by Trending, then the configured social score and
unique accounts. All uses the same ordering for its social rank, adding global card samples
where no regional topic matched. A match contributes once. Card activity is batched before
reordering. Standalone topics take up to `socialSlots` evenly spaced reserved positions
(3 and 6 by default) among `maxStories` cards, and can fill vacant news positions.
Keep slots between zero and maxStories. The news candidate count also uses maxStories.

The `trending` settings apply to both signals. Use positive `minimumAccounts` and
`growthFactor`, and a `windowMinutes` long enough for a full discovery cycle with two
windows fitting in `discoveryWindowHours`. Social score weights live in `weights`.
Counts are sampled and may understate activity when pages fill between refreshes.

### Independent social discovery

Discovery shares the news trigger and runs on odd UTC minutes. It rotates one configured Bluesky search per invocation,
independent of news clicks. The default 12 searches take 24 minutes to cycle. The carousel
refreshes every 10 minutes. Counts reflect sampled public posts, not platform totals.

Edit `src/data/social.json` to configure enabled regions, plain search phrases, entity names,
language codes, ranking weights, thresholds and slots. Global covers the remaining matching
global languages. Regional matches require a configured entity. Region choices apply to the
News carousel and automatic feed and are saved locally under `aster.stories`. Every ten
minutes the feed reads one recent post per topic, up to eight per search phrase, including
topics below the carousel threshold. Tech uses the technology sample and Environment uses
climate. News mixes all samples with articles in All, shows only articles in Coverage and
only posts in Discussions. On a cache miss, missing technology, climate, Indonesia and
breaking news samples can be filled directly from Bluesky without changing rankings.
Section, topic and outlet filters exclude automatic posts.

Apply migration 0018 during deployment. The Worker can also initialize the same tables
on first use. Public post metadata, text, links and author IDs expire after 24 hours.
Six-hour clusters require five distinct DIDs and at least two different texts. Ranking uses
account count, growth, freshness and text diversity. Trending also requires enough uncapped
samples in both hours. English embeddings have a separate estimated 60,000-token daily
ceiling. Indonesian uses lexical and entity matching with bilingual event terms.

Read-only endpoints are `/api/social/feed`, `/api/social/regions`, `/api/social/stories` and
`/api/social/stories/<id>`. Check the scheduled logs and inspect `social_samples` after
deployment. The first cycle may return an empty list. Disabling every region stops collection.
