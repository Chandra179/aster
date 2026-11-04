# Architecture

Aster (repo `aster`, served at <https://aster.chan179.com>) aggregates posts from ~47 engineering and research blogs and community feeds into one fast, filterable reading list. It runs entirely on the **Cloudflare free plan**: one Worker, one KV namespace, one D1 database and the Workers AI binding. Most design decisions follow from that plan's limits (10 ms CPU per invocation, 1,000 KV writes/day, 50 subrequests, 10,000 AI neurons/day).

## 1. System overview

```
                       ┌────────────────────────── Cloudflare Worker (worker/src/index.ts) ───────────────────────────┐
 Browser               │                                                                                               │
 (static Astro page) ──┼─► /reads.json /reads-head.json /reads.xml ──► reads.ts ──► KV (FEEDS)  ◄── ingest.ts (cron 1)  │──► blog RSS/Atom feeds
 localStorage          │                                                                         ◄── ai-classify.ts    │──► Workers AI (embeddings)
                       │                                                                                               │
                       ├─► /auth/login|callback|logout, /api/me ──► auth.ts ───────────────────► D1 (DB)               │──► Google OAuth
                       ├─► /api/state ───────────────────────────► state.ts ───────────────────► D1                    │
                       ├─► /api/feeds ───────────────────────────► userfeeds.ts ──► D1 + KV  ◄── refreshUserFeed (cron 2)│──► user-supplied feeds
                       ├─► /api/summary ─────────────────────────► summary.ts ───► D1 + Workers AI (LLM) + blog pages  │
                       ├─► /api/ai-status, /api/ai-eval ─────────► ai-classify.ts / ai-eval.ts                         │
                       ├─► /api/news* ───────────────────────────► news.ts (D1 `news_posts`, cron 3 reads feeds)         │──► news RSS feeds
                       └─► anything else ───────────────────────► ASSETS (dist/, the built Astro site)                 │
                       └───────────────────────────────────────────────────────────────────────────────────────────────┘
```

| Layer | Technology | Where |
|---|---|---|
| Front end | Astro 7 (static output), Tailwind 4, one large client script | `src/pages/index.astro`, `src/layouts/BaseLayout.astro` |
| Shared logic | Plain TypeScript, no framework, used by both page and Worker | `src/lib/` |
| Backend | Cloudflare Worker (fetch + scheduled handlers) | `worker/src/` |
| Feed cache / aggregate | Workers KV (`FEEDS`) | – |
| Accounts, sync, subscriptions, summaries | D1 / SQLite (`DB`), migrations in `migrations/` | – |
| AI | Workers AI (`AI`): embeddings for topics, a small LLM for summaries | – |
| Config | `worker/wrangler.jsonc`, `src/data/sources.json` | – |

The Worker is the entry point for the whole site: `assets.run_worker_first` routes only `/reads.*`, `/reads/*`, `/auth/*` and `/api/*` to code; every other request is served directly from the static `dist/` build (`run_worker_first` list in `wrangler.jsonc`; the fall-through is `env.ASSETS.fetch`).

## 2. Repository layout

```
src/
  data/sources.json      curated source list (name, siteUrl, feedUrl, logo, category, kind) – single source of truth
  data/news-sources.json general news feeds (name, outlet, section, feedUrl) for the News view
  lib/                   code shared by page and Worker (feeds, categories, filters, search, trending (the post and story types), stories, news, environment-topics, read-state, sync, url helpers)
  pages/index.astro      the only page: markup + ~1,200-line client script
  layouts/BaseLayout.astro, styles/global.css
worker/
  src/index.ts           router + scheduled() entry
  src/ingest.ts, store.ts, reads.ts          curated-feed pipeline and its read path
  src/auth.ts, state.ts, http.ts             Google sign-in, sessions, read/saved sync, HTTP helpers
  src/edge.ts, usage.ts                      the edge copy of public JSON (keyed by path, GET/HEAD only); atomic daily allowances in D1
  src/userfeeds.ts                           feeds that signed-in users add themselves
  src/ai-classify.ts, ai-topics.ts, ai-eval.ts   AI topic fallback (+ evaluation endpoint)
  src/summary.ts                             on-demand AI summaries
  src/news.ts                                general news into D1, with embeddings, and /api/news* (cron 3)
  eval/labels.json       hand-labelled posts for scoring the topic method; eval/score.ts scores the rules on them (`npm run eval:rules`)
scripts/                 stories-now.ts: prints the News or Environment stories with the site's own code, from saved copies of the endpoints
  wrangler.jsonc, README.md
migrations/              D1 schema 0001..0013
docs/ai-classification-design.md
public/                  logos, favicon, _headers (cache + security headers)
```

## 3. Data flows

### 3.1 Ingest (curated sources) – cron `*/5 * * * *`

`scheduled()` → `runIngest` (`worker/src/ingest.ts`):

1. **Pick one source** – the most overdue (`SOURCES_PER_RUN = 1`, to stay under 10 ms CPU). A source is trusted for an adaptive time (`ttlMs` in its meta, `refreshAfterMs` in `ingest.ts`): a quarter of the median gap between its latest posts, clamped to 2–24 h, and never more than the 6 h default (`CACHE_TTL_MS`) when the read found new posts or there are fewer than 5 dated posts; a transiently failed one is retried after 1 h; a site's `Retry-After` is honoured up to 24 h. A marker (`ingest-attempt`) is written first so a run killed by the CPU limit demotes that source instead of retrying it forever. `CACHE_VERSION` forces refetch after parser changes.
2. **Fetch** – `fetchFeedConditional` (`src/lib/feeds.ts`) sends `If-None-Match`/`If-Modified-Since`; a 304 costs nothing. The cron path wraps it in `fetchWithRetry` (exponential backoff 5–80 s for network/408/5xx; 429 is not retried).
3. **Parse** – `fast-xml-parser` handles RSS and Atom; text is stripped to a ≤200-char summary, ≤100 items per source, feed text capped at 100 KB.
4. **Categorize** – `categorize()` (`src/lib/categories.ts`) scores tags/title/summary against keyword rules for 7 fixed topics and returns up to 2 topics plus a confidence (`by: rules | weak | label | ai`). `withSubtopics()` then adds up to 2 sub-topics of AI and ML ("AI and ML: ML Systems", stored in the same `categories` list; see §5).
5. **AI fallback** – for low-confidence *new* posts only, if `AI_CLASSIFY=on`, the classifier assigns a topic via embeddings (see §5).
6. **Merge** – fresh posts merge into that source's archive (`MAX_ITEMS_PER_SOURCE` = 30 listed + 20 older kept; posts that fall out of the feed stay).
7. **Write** – the `aggregate` KV key, plus derived `reads-json` (full) and `reads-head` (the 3 newest posts per source, `HEAD_PER_SOURCE`, small) copies. A run that reads a source writes the attempt note and `aggregate` (2 KV writes), plus `reads-json` and `reads-head` when what the page shows changed (4 in all). The aggregate header tracks the source names: a changed source list rebuilds both published copies even when no feed is due; older headers rebuild them once. A run with nothing due and an unchanged source list writes nothing. The free plan allows 1,000 KV writes a day for the first three crons together (news uses D1), so check the real count in the dashboard's KV metrics after adding sources.

**Storage format** (`store.ts`): `aggregate` is a *text* blob with one line per source (header + per-source lines). A run parses only the line it is updating and copies the other lines verbatim, because deserialising ~1,000 posts alone would exceed the CPU budget.

### 3.2 Serving reads

- `/reads.json` and `/reads-head.json` (`reads.ts`): served from KV with `Cache-Control: max-age=300` and a long stale window; if absent (fresh deploy) the request itself triggers one `runIngest`, else `503` with `Retry-After`. Curated JSON and RSS edge keys include the configured source names so a source removal bypasses copies left by older deployments; caller query strings cannot change this revision.
- The page loads the small **head** list first so it can paint quickly, then the full list.
- `/reads/news.xml`, `/reads/environment.xml`, `/reads/invention.xml` (`news.ts`, `serveLaneRss`): RSS of the 50 newest posts of one lane from D1 (the last 48 hours), kept at the edge five minutes; 404 where news is off. The menu's RSS link points at the open lane's feed.
- `/reads/topic/<topic>.xml` (e.g. `ai-and-ml`, `other`) and `/reads/blog/<blog>.xml` (`reads.ts`, `serveFilteredRss`, names from `src/lib/feed-slug.ts`): RSS of the 50 newest posts of one topic or one blog, filtered from the ready-made `/reads.json` body (one `JSON.parse` of the full list per edge miss, kept at the edge five minutes); an unknown topic or blog is a 404 with no KV read. In Tech the menu's RSS link points at the chosen topic's or blog's feed when exactly one is chosen.
- `/reads.xml`: RSS of the 50 newest posts *among the head copy* (about 3 per source, ~140 posts), so changing `HEAD_PER_SOURCE` or `RSS_ITEMS` changes what feed readers see.

### 3.3 Accounts and sync (optional)

Sign-in is off until `DB`, `GOOGLE_CLIENT_ID` and the `GOOGLE_CLIENT_SECRET` secret all exist (`authEnabled`); anonymous reading always works.

- **Login**: `/auth/login[?next=/?...]` → Google (OAuth 2.0 code flow + PKCE, state in a short-lived `oauth` cookie; `next`, if given, rides in it as a fourth part and is where the callback sends the reader back to: `safeNext` accepts only the home page with a query string, anything else goes to `/`. The story Summarise button uses it to return to the same story with `summarise=1`, which writes or shows its summary) → `/auth/callback` verifies and creates a server-side session: an HttpOnly cookie whose **SHA-256 only** is stored in `sessions` (30 days). Only Google `sub`, name and picture are stored, never email. `SITE_ORIGIN` pins the redirect URI.
- **State**: `/api/state` (GET/POST, `state.ts`) syncs read/unread and Saved posts per user in `article_state`. Writes are last-write-wins per post using client timestamps (`updated_at`, `archived_updated_at`); max 500 changes per request, 1,000 saved posts. POSTs are checked with `sameOrigin`.
- **Client side** (`src/lib/read-state.ts`, `sync.ts`): localStorage is the primary store. Changes are recorded in a *pending* map and pushed; the server's state is merged back and pending entries are cleared once confirmed. The last synced user id is remembered so switching accounts doesn't leak state between users.

### 3.4 User-added feeds ("My feeds")

`/api/feeds` (`userfeeds.ts`), signed-in users only, max 20 per user. Every address that is not already stored and fresh is fetched and written to KV (one of the scarce 1,000 writes a day), and the 20-feed cap counts only feeds followed right now, so adding and removing could repeat without end. `feed_usage` therefore caps the fetches an account starts per UTC day (`FEED_ADDS_PER_USER_DAY`, 30) and for the whole site (`FEED_ADDS_SITE_DAY`, 150); the limit is taken atomically (`usage.ts`) before the fetch, counts a failed fetch too, and answers 429. A feed someone already follows and that was fetched recently is reused and costs nothing.

- D1: `feeds` (one row per URL: fetch state, shared by all followers) and `subscriptions` (private, per user). KV: posts under `userfeed:<hash>`.
- **SSRF defences**: only plain public `https://` URLs (no IPs, ports, credentials, internal names – `normalizeFeedUrl` / `checkFeedUrl`, a hostname pattern plus URL parsing), every redirect re-checked, ≤3 redirects, 1 MB and 8 s limits.
- **Second cron** `2-59/5 * * * *` (`USER_FEEDS_CRON`, separate invocation = its own CPU budget) refreshes the one most-overdue followed feed: every 3 h, exponential backoff 15 min→24 h on failure. A feed nobody follows is deleted. The attempt is written to D1 *before* the fetch, as a failure (`fail_count + 1`, error `CRASH_ERROR`) and replaced by the result: a feed that runs the invocation out of CPU while it is parsed would otherwise stay the most overdue feed and starve all the others (the curated ingest does the same with its `ingest-attempt` marker). Only the first 100 KB of a feed is parsed (`limitFeedText`, as for the curated sources), because parsing costs CPU in proportion to size and a run has about 10 ms.
- **Parser limits**: feeds are text from anyone, so `PARSER_LIMITS` in `src/lib/feeds.ts` fixes what a feed may ask of fast-xml-parser: external entities are refused, at most 20 declared entities of 1,000 characters, expanding to at most 100,000, and 100 levels of nesting. `maxTotalExpansions` is deliberately not set: it also counts `&amp;`/`&lt;`, so any value that stops an entity flood also rejects an ordinary feed that carries its HTML escaped.
- These posts are not AI-categorized.

### 3.5 AI summaries

`POST /api/summary` (`summary.ts`): signed-in only, `SUMMARY=on`. Fetches the post page — **only on hosts derived from `sources.json`** (https, no credentials, ≤3 redirects, 1 MB, 8 s) — sends ≤12,000 chars (the start and the end of a longer text) to `SUMMARY_MODEL` (Llama 3.2 3B), together with the post's title and description. Those two come from the stored post (`storedPost`: one KV read of `aggregate`, searching each source's text for the link and parsing only the source that holds it), never from the request, which carries only the link: the summary is kept for every reader, so text a caller chose and the model followed would be served to everyone. A link the aggregator does not hold is refused (422, "no longer in the list") before the page is fetched or anything is charged, so the endpoint cannot be used to have the Worker fetch an arbitrary page on a listed host (a Medium subdomain, say); an old saved post that has left the list can still be read if it was summarised before, because a stored summary is served first, stores 3 bullets in `summaries` (one per link, so each post is summarised once; cached reads are free). Daily quotas in `summary_usage`: 20 per user (`SUMMARY_PER_USER_DAY`; 10 if unset), 300 per site (UTC day). A unit is taken atomically (`usage.ts`) just before the model runs, not after a good summary, and is given back only if the model call itself throws: an unreadable page costs nothing, but a reply that is not a summary (`NO_SUMMARY`, no bullets) does, because the model ran. Otherwise a caller who steers the model through `title`/`description` could spend the AI allowance for free. Page fetching and the model are injected (`SummaryDeps`) so tests need neither network nor Workers runtime.

**Story summaries** (`story-summary.ts`, `POST /api/story-summary`, migration 0010): the Summarise button in the bar under the News and Environment story strip. The browser finds stories, so the request lists all the story's posts (links, at most 30) and the Worker works only from what `news_posts` stored for them: the newest post of each outlet, and when there are more than 6 outlets `pickOutlets` takes 6 that differ (the outlet whose words overlap the others most, then each time the one least like those already taken; a post with hardly any description counts half; words only, no AI), as `Outlet: title. description`, so nothing is fetched from the outlets and request text cannot steer a summary every reader sees. One call to the same model gives 3 bullets under a prompt of its own. Each bullet then has to pass a plain string check (`isGrounded`): every number, and every capitalised word that does not start a sentence, must appear in the text the model was given; with fewer than 2 bullets left the reader gets `{ fallback }` instead, one outlet's own description (the post whose words overlap the others most), which is not kept. The summary is kept in `story_summaries` with the links it was written from; a request for a story whose posts overlap a stored one by at least half (Jaccard) is given it again, even if an outlet has joined since (the summary is not rewritten). The answer carries `outlets` (the ones the model read) and `total`, and the panel says "6 of 10 outlets" when they differ. `make: false` is a free look, which the page sends as soon as a signed-in reader picks a story, so a summary somebody already made shows at once. Signed-in only (signed out, the panel is a single "Sign in with Google" button and nothing is sent); writing one takes one of the reader's daily allowance (the same `summary_usage` counters as a post summary: 10 a day each, 300 for the site), a failed model call gives the unit back, a fact-check failure does not (the model ran). Rows are deleted after 3 days.

### 3.6 General news (News view)

Full design and the reasons for each number: [`docs/news-trending-design.md`](docs/news-trending-design.md). In short: ~24 general news feeds (`src/data/news-sources.json`, with an `Asia` section; Xinhua's feed is stale and shows no posts, and Viet Nam News is UTF-16, decoded by `decodeFeed`) are read by a third cron (`*/2 * * * *`, `NEWS_CRON`) into **D1** (`news_posts`, `news_feeds`, migration 0005), because KV's 1,000 writes a day are already largely spent by the blog ingest. Each run reads the one feed that has waited longest, parses only the first 40 KB of it, keeps posts of the last 48 hours, embeds up to 20 new ones and deletes rows older than 4 days. `GET /api/news`, `/api/news-vectors` (edge-cached 5 minutes, under the path alone so a `?x=1` cannot force a fresh D1 read; any method but GET/HEAD gets 405) and `/api/news-status` serve it; the page fetches the first two only when the News chip is opened. Needs `DB` and `AI_CLASSIFY` `on`. News posts never enter "All".

## 4. Front end

`src/pages/index.astro` is a single static page: markup plus one client `<script>` that is bundled by Astro. It is deliberately framework-free.

- **State**: fetched items, source info, read/saved maps (localStorage via `read-state.ts`), selected sources/topics, tab (All / Read / Unread / Saved), sort, query. **Mute** (Sources sheet, Tech blogs only) leaves a blog's posts out of `allItems`, so counts, chips and search skip it; it is kept in localStorage (`muted.ts`) and, signed in, synced like saved posts through `/api/state` (`mutes`, table `muted_sources`, migration 0012, newest change wins, at most 200). **Muted words** (same sheet, Tech segment) hide Tech posts with a whole word or phrase in the title or summary (`muted-words.ts`, case-insensitive); each is stored in the same muted set as `word:<text>`, so it syncs through the same rows with no new table; at most 50. **Followed words** use the same sheet and set (`follow:<text>`, 50 at most): a matching Tech post gets an amber Following label and a `Following` chip is added to the topic row (`filterTopics` adds it to the post's topics, so it filters like any topic). **Keys** (`keys.ts`): j/k move between rows, s saves, m toggles read, o opens; ignored while typing or with Ctrl/Cmd/Alt, and while a dialog is open.
- **Search**: client-side `minisearch` index (`search.ts`) over title, source, topics and summary with field boosts, typo tolerance only for longer terms, and highlight segments.
- **News view**: a "News" chip (shown when `/api/news-status` says news is set up) opens a news-only view: section chips (World, Economy, Politics), a sideways strip of top stories (outlet logos, how many outlets, when it started and last moved) and every news post newest first. Picking a story narrows the list to its posts. State is in the address (`news=1`, `section`, `story`). The grouping runs in idle time, after the list is drawn.
- **What should I read next?**: a selected story in News, Environment or Invention opens a native dialog with a visible reference, additional details from other excerpts and differences in emphasis, alongside up to three original-report cards with outlet selectors. Current section/source filters apply. `POST /api/story-coverage` uses only stored headlines/excerpts, reviewing the reference plus up to five other outlets. Model output selects complete fields and fixed focus labels; it cannot generate prose or URLs. Anonymous readers reuse cached insights; explicit signed-in generation consumes the existing summary quota plus a 20-call/day coverage site ceiling. Content-addressed snapshots and atomic pending leases live in migration 0013; changed analyzed text invalidates results. Sparse, similar, unrelated or unavailable evidence leaves original reports usable. No bias, truth or factual-disagreement judgments. Summary selection is unchanged; original links use normal read state. See `docs/coverage-insights.md` for the API, budget limits, evaluation and release steps.
- **Filtering**: one row of topic chips (built from the topics the posts have, one chip per topic with ≥10 posts, not from the sources' own labels; sub-topics and `kind` are still stored but have no chip of their own), a "News" chip (§3.6; stories live only there), and a Sources dialog behind the ⋯ menu (select all/none, per-source status); "My feeds" form calls `/api/feeds` after a client-side `checkFeedUrl`.
- **Pagination**: "load more" over the filtered list.
- **Security**: Astro's `security.csp` emits hashes for inline scripts; `connect-src` is `self` plus Cloudflare Insights; `public/_headers` adds `frame-ancestors 'none'`, `nosniff`, referrer policy, and immutable caching for `/_astro/*`.

## 5. Topic classification

Detailed in [`docs/ai-classification-design.md`](docs/ai-classification-design.md). Summary:

1. **Rules first** (`categories.ts`): weighted keyword match (tags 3, title 2, summary 1) over 6 topics: AI and ML, Infrastructure, Security, Data, Languages, Web and Mobile. Max 2 topics. Sub-topics (`SUBRULES`: Language and Agents, Vision and Robotics, Safety and Alignment, ML Systems, Applied ML) are scored the same way but only for a post that already has the parent, need a score of 2 (a title or tag word), and are kept out of `RULES` on purpose: every `RULES` entry becomes an AI centre, and overlapping sub-topics could pull the agreement check below its floor and switch the stage off. Below `LOW_SCORE` the post is low-confidence and falls back to the source's label.
2. **Embedding fallback** (`ai-classify.ts`, `ai-topics.ts`): topic "centres" are the mean embeddings (`bge-small-en-v1.5`) of real posts the rules were sure about (≤8 per blog, ≤40 per topic), cached in KV (`topics:v2`), rebuilt every 14 days. A leave-one-out `agreement` ≥ 0.6 gates the stage (`ready`). Posts are embedded ≤20 per run in one batched call; nearest centre by cosine similarity wins, with a second topic if within 0.04, and posts below `minSim` keep the label.
3. **Budget guard**: estimated tokens per UTC day capped at 3 M (`DAILY_TOKEN_CAP`, ≈60% of the free allowance); the classifier never throws – on any failure the rules' answer stands.
   The embedding job that is not the topic stage has a ceiling of its own (`embed-plan.ts`): News 400,000 estimated tokens a day (`ai_usage` in D1). A normal day is about a quarter of that. A call that fails is counted too. This is a ceiling per job, not a shared pool: together with the 3 M of the topic stage and the summaries (about 20 neurons each, up to 300 a day) they can add up to more than the 10,000 neurons of the free plan, so watch the dashboard's Workers AI usage.
   A batch that fails is marked (`embed_failed_at`), left alone for 15 minutes, and then retried one post at a time, one per run, so a post the model rejects fails alone instead of holding back the 19 posts batched with it and every post behind them.
4. `/api/ai-status` reports readiness/agreement; `/api/ai-eval` (unauthenticated and closed unless `AI_EVAL` is set to `on` in the dashboard; it is no longer in `wrangler.jsonc`) scores the method against `worker/eval/labels.json`.

## 5b. Stories by meaning

The News and Environment views group posts by what they are about, not by shared words (`src/lib/stories.ts`, settings in `NEWS_STORIES`). Blog and research Trending (word counts and a vectors cron over the blogs) was removed; nothing on the page used it.
- **Vectors:** the News cron embeds each new post with the same model as the topic stage (§3.6) and keeps the vector in D1; `GET /api/news-vectors` serves them.
- **Grouping runs in the browser,** because comparing every post with every other is too much CPU for a Worker run on the free plan. Every pair is turned into a z-score against the window's own pairs (the model scores unrelated posts very high, so a fixed cosine cutoff would join everything). Two posts link when z is at least `Z_LINK` (3.5) and each is among the other's `NEIGHBOURS` (8) closest; linked posts form a story, cut down to its tightest posts when their average z is under `Z_AVG` (3.5). A story needs 2 outlets (`research` outlets in the Environment lane never count). Posts of the last 48 hours; stories are ranked by how recently each outlet last wrote about them, a story whose newest post is over 36 hours old is dropped, and at most 8 are shown. The name is the headline of the story's most central post.
- **Settings** were set on one news snapshot (1 Nov 2026, 14 labelled cases); re-check them on a second snapshot. See `docs/news-trending-design.md`.
- **Cost:** the grouping is a dot product per pair of posts, so it grows with the square of the posts. `findStories` keeps one block of unit vectors and each post's `NEIGHBOURS` closest posts, not a posts x posts table, and the page groups only when its input changed.
- **Tuning:** save `/api/news` and `/api/news-vectors` and run `scripts/stories-now.ts news.json news-vectors.json --pairs`; it prints the stories, the z of the labelled pairs in `worker/eval/news-stories.json` and whether each case comes out as labelled; `--sweep` does the same over a grid of settings. Change `Z_LINK`, `NEIGHBOURS`, `Z_AVG` from the data, not by guess.

## 6. Data model

**D1** (`migrations/`):

| Table | Purpose |
|---|---|
| `users` (0001) | Google `sub` (unique), name, picture |
| `sessions` (0001) | `token_hash` PK, user, expiry; cascade delete |
| `article_state` (0001, 0002) | per (user, link): `read_at`, `archived_at` (saved time), `archived_item` JSON snapshot `{source,title,date}`, `updated_at`, `archived_updated_at` |
| `feeds` (0003) | shared fetch state per user-added URL |
| `subscriptions` (0003) | private user ↔ feed link, label |
| `summaries` (0004) | `link` PK → 3 bullets, model |
| `summary_usage` (0004) | per-day counters (`user_id='*'` = site total), shared by post/story summaries and coverage analysis |
| `muted_sources` (0012) | per account, the blogs (and `word:` entries for muted words) muted in the Sources sheet, with the time of the last change so the newest wins between devices |
| `story_summaries`, `story_summary_links` (0010) | one AI summary per story with the posts it was written from, and a link → summary index; deleted after 3 days |
| `coverage_analysis`, `coverage_usage` (0013) | content-addressed excerpt analysis snapshots with short generation leases; secondary daily site ceiling within the existing shared summary quota |
| `feed_usage` (0006) | per-day count of feed fetches users started (`user_id='*'` = site total), see §3.4 |
| `news_feeds` (0005) | read state per news feed: checked_at, ok/error, ttl, retry_at, validators |
| `news_posts` (0005, 0007) | one row per news post of the last 4 days: outlet, section, title, summary, date, embedding (base64) and its model, and `embed_failed_at` (when the model last failed to embed it) |
| `ai_usage` (0007) | estimated tokens the News embedding sent on a UTC day, one row per job (`kind='news'`) |

**KV** (`FEEDS`): `aggregate` (per-source text lines), `reads-json`, `reads-head`, `ingest-attempt`, `topics:v2`, `userfeed:<hash>` (an old `vec:v2` key from the removed blog-vectors cron may still sit in KV; it is never read and can be deleted).

**Browser localStorage**: `reads:read:v1`, `reads:pending:v1`, `reads:saved:v1`, `reads:saved-pending:v1`, `reads:synced-user:v1`.

## 7. Cross-cutting concerns

- **Public read routes** (`/reads.json`, `/reads-head.json`, `/reads.xml`, `/reads/<lane>.xml`, `/api/news*`, `/api/ai-status`, `/api/ai-eval`) are all served through `edge.ts`: the edge copy is keyed by path alone, only successful GET responses are stored, other methods get 405. The failure text they show (`sources[].error`, news `feeds[].error`, `/api/ai-status`) is cleaned by `public-error.ts`: only the messages the code writes itself are kept, a network or TLS exception is shown as "Could not be fetched"; the full text stays in the stored state and Workers Logs.
- **Free-plan budgeting** is the main architectural driver: one source per cron run, text-line aggregate, conditional GETs, no-op runs write nothing, three crons for separate CPU budgets, news in D1 because KV writes are the scarcest limit, AI/summary daily caps, smart placement to keep D1/KV calls near each other.
- **Security**: PKCE + hashed server sessions; same-origin checks on mutating endpoints; host allow-listing and URL validation against SSRF; secrets only via `wrangler secret`; recommended WAF rate limits on `/auth/*` and `POST /api/feeds` (see `worker/README.md`).
- **Graceful degradation**: sign-in, AI classification and summaries are each feature-flagged/optional; anonymous reading and the rules-only classifier always work.
- **Testability**: logic is kept in pure modules with injected dependencies (fetchers, AI, storage). Tests use Node's built-in runner with `--experimental-strip-types` (`npm test`); SQL paths run against `node:sqlite` via `worker/src/test-db.ts`.

## 8. Build, test, deploy

- `make dev` – Astro dev server (no feed data). `make local` – build, then `wrangler dev --local` on `127.0.0.1:8787`; `make ingest` triggers the scheduled handler once per source.
- `npm test` – unit tests for `src/lib` and `worker/src`. `npm run build` – `astro check && astro build` into `dist/`.
- Deploy: Workers Builds on push to `main` (`npm ci && npm test && npm run build`, then `wrangler deploy`), or `make deploy` (tests, build, `d1 migrations apply`, `wrangler deploy`). Settings live in `wrangler.jsonc`; secrets (`GOOGLE_CLIENT_SECRET`) are set out of band. See `worker/README.md`.

## 9. Known limits and trade-offs

- Throughput: one source per 5 minutes means a full refresh of 51 sources takes ~255 minutes; adding sources lengthens it. Adaptive refresh times let quiet blogs use fewer slots, so more sources fit before some go stale.
- CPU headroom shrinks with every source. A run decodes the whole aggregate, rebuilds both published lists and encodes all three KV values, and that work grows with the number of stored posts, not with the one feed it reads. In a local benchmark (Node, 50 posts per source) going from 34 to 47 sources took that part from about 10 ms to about 16 ms on a slow shared machine, against a 10 ms limit; the absolute figures are not production's, but the ratio is. Sources whose posts turn over fast (arXiv, Hacker News) are capped with `maxStored` to add as little as possible to this. Watch the Worker's CPU time and any "Could not be read in time" errors in `/reads.json` after adding sources. Feeds that list hundreds of items (arXiv) are cut to 100,000 characters after the body is downloaded and decoded; a multi-MB body costs a few ms of decoding on top.
- The aggregate lives in a single KV value, so archive size is bounded (50 posts/source, 25 MiB KV value limit) and each write rewrites it.
- Topic accuracy is measured on 134 hand-labelled posts from 24 sources (`npm run eval:rules`: main topic right 81%, exact set 57%, rules only, so posts the rules cannot decide fall back to the source label here, where the live AI stage would decide). Many of the 43 newest labels were chosen from posts the rules got wrong, so the score is somewhat optimistic until more posts are labelled. Sub-topics have no labels, and a linear classifier trained on the stored embeddings is untried.
- `index.astro` concentrates UI state and logic in one script; `src/lib` holds the testable parts.
- News Trending's grouping settings were set on one day of labelled news (`scripts/stories-now.ts`) and should be re-checked on another. Wire copy counts as several outlets.
- Last-write-wins sync by client clock; clock skew can reorder edits across devices.
- The summary model is small and summaries are cached permanently per link.

## 10. Reddit sources and trust labels

- The Reddit sources were removed: Reddit returned 403 to the Worker for the `.json` listing and for `.rss`. The reader below is kept for use with OAuth, which needs Reddit's approval. A source whose `feedUrl` is a Reddit `top.json?t=day&raw_json=1` listing is read by `src/lib/reddit.ts` (up to 400,000 characters, link posts at or above `minScore`; images, videos, galleries, crossposts and Reddit pages are skipped). `raw_json=1` stops Reddit escaping `&`, `<` and `>`. Requests carry `REDDIT_USER_AGENT`, since Reddit asks for a unique, descriptive agent and its API rules require OAuth2; plain `.json` is undocumented and may be refused (403/429) from Cloudflare addresses, which shows as a failing source and is not retried before the cache time.
- `trust` on a source (`state`, `promotional`, see `src/lib/trust.ts`) is display only: a label on its posts, and a note on a News story with no edited outlet. A personal feed is never labelled. The same link from several sources is listed once, under the most trusted source.

