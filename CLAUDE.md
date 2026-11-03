# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Aster (`aster`, https://aster.chan179.com): an Astro static page plus one Cloudflare Worker that aggregates ~47 engineering and research blogs. `architecture.md` is the detailed design (read it before changing ingest, storage, AI or auth); `worker/README.md` has deploy and setup steps; `docs/ai-classification-design.md` covers the topic classifier.

## Commands

```sh
npm test                      # all unit tests (node:test, no build needed; the SQL tests need Node 22 for node:sqlite; Astro 7 needs Node 22.23.4 or newer)
node --disable-warning=ExperimentalWarning --test --experimental-strip-types src/lib/trending.test.ts   # one test file
npx astro check               # type-check .astro and .ts (the Worker has its own tsconfig: npm run typecheck:worker; npm run build runs both)
npm run test:page             # after `npm run build`: drives the built page in headless Chromium against fake API routes (e2e/page.e2e.ts; needs Playwright installed, skips itself without it)
npm run build                 # astro check + astro build -> dist/
make local                    # build, then run the Worker at http://127.0.0.1:8787 (wrangler dev --local)
make ingest                   # with `make local` running: trigger every source once
make deploy                   # test, build, apply D1 migrations, wrangler deploy
npm run eval:rules            # score the word-rule topic classifier on worker/eval/labels.json
```

There is no linter. TypeScript runs directly under Node (`--experimental-strip-types`): use `.ts` extensions in relative imports and no TS-only runtime features (enums, parameter properties). Tests are picked up by the glob in the `test` script (`*.test.ts` under `src/` and `worker/src/`).

Scripts that use the same code as the site against real data:
- `scripts/stories-now.ts news.json news-vectors.json [--lane environment] [--now latest] [--pairs] [--sweep] [--z-link N --neighbours N --z-avg N]`: News or Environment stories, for tuning on saved copies of `/api/news` and `/api/news-vectors`; `--pairs` and `--sweep` score `worker/eval/news-stories.json` (logic in `src/lib/stories-eval.ts`).

## Architecture (the parts that span files)

- **One Worker serves everything** (`worker/src/index.ts`). `assets.run_worker_first` in `worker/wrangler.jsonc` routes only `/reads.*`, `/auth/*`, `/api/*` to code; everything else is the static `dist/` build. `src/lib/*` is shared by the page and the Worker (the Worker imports it by relative path), so it must stay free of DOM and Node-only APIs.
- **Cloudflare free plan limits drive the design**: 10 ms CPU per invocation, 1,000 KV writes/day, 50 subrequests, 10,000 AI neurons/day. That is why each cron run ingests only the one most overdue source, why `/reads.json` is stored pre-built in KV and passed through unparsed, and why heavy work (Trending grouping) runs in the browser. Avoid adding per-request CPU or KV writes.
- **Three crons** (`wrangler.jsonc`, constants in the code must match): `*/5` ingest (`ingest.ts`), `2-59/5` user feeds (`userfeeds.ts`), `*/2` general news (`news.ts`). Separate crons exist to get separate CPU budgets; a free account allows five.
- **News** (the page's "News" chip): ~24 general news feeds (US/UK/Middle East plus an `Asia` section: China, Japan, Korea, Singapore, Vietnam, Indonesia) in `src/data/news-sources.json`, kept in **D1** (migration 0005), not KV, with their own embeddings; served by `/api/news`, `/api/news-vectors`, `/api/news-status` and grouped in the browser by `stories.ts` with `NEWS_STORIES`. News posts never enter "All". **Environment** (the page's second parent chip beside News) runs on the same pipeline: its feeds are in `src/data/environment-sources.json` (global only; the chips under it are topics, not regions: `src/lib/environment-topics.ts` picks up to `MAX_ENV_TOPICS` (2; set it to 1 for one topic per post) per post from word lists in the browser, so no stored column; the chips are four groups (Nature and land, Energy and policy, Climate and weather, Pollution and water) over finer word lists, since ten topics left most with one or two posts; `role: research` outlets such as NASA and the link aggregator The Daily Climate are listed but never counted toward a story; a feed with `topicalOnly` (BBC Science & Environment, Guardian Environment) shows only posts that match a topic; the word lists are checked against real posts in `worker/eval/environment-labels.json` by `environment-topics.test.ts`), stored in the same D1 tables with `lane = 'environment'` (migration 0009), read by the same cron, served by `/api/news` with a `lane` on each post, and grouped in the browser per lane. The feeds were confirmed reading on 1 Nov 2026; a wrong one shows as failing in the Sources list. **Invention** (a third parent chip, lane `invention`) is the same pipeline again: seven feeds in `src/data/invention-sources.json` (New Atlas, Interesting Engineering, Hackaday, Core77, Inhabitat, WIPO Magazine as `role: research`, IEEE Spectrum), one section, no chips under it, no migration (`lane` is free text). The feed addresses were written from memory and are unconfirmed: a wrong one shows as failing in the Sources list. A lap of the three lists is longer (about 45 feeds). Needs `DB` and `AI_CLASSIFY` on. Settings were set on one snapshot only: read `docs/news-trending-design.md` before changing them, and tune with `scripts/stories-now.ts`.
- **Sources** are `src/data/sources.json` (name, feedUrl, `category`, optional `kind`: `Research` or `News`). Stored state is a text format (`FORMAT` in `worker/src/store.ts`); changing what is stored means bumping `CACHE_VERSION` in `ingest.ts` so old posts are re-read.
- **Reddit and trust labels**: 12 subreddits sit in `src/data/sources.json` as Tech sources whose `feedUrl` is a Reddit `top.json` listing; `src/lib/reddit.ts` keeps link posts at or above the source's `minScore` (default 50), and `fetchFeedConditional` routes them there. Reddit may refuse Cloudflare IPs (403/429): that shows as a failing source and is untested until deployed. An optional `trust` on any source (`state`, `community`, `promotional`; `src/lib/trust.ts`) puts a label on its posts in the page; it is display only and is not stored.
- **Topics**: word rules in `src/lib/categories.ts` first; posts they cannot place go to the AI stage (`ai-classify.ts`, `ai-topics.ts`, bge-small embeddings vs topic centres built from rule-confident posts). Gated by `AI_CLASSIFY`.
- **Stories** (News and Environment only; the blog and research Trending, with its vectors cron and `/api/vectors`, was removed): `src/lib/stories.ts` groups posts by meaning from the vectors at `GET /api/news-vectors`. `Z_LINK` 3.5, `NEIGHBOURS` 8 and `Z_AVG` 3.5 were set on one news snapshot (1 Nov 2026, 14 labelled cases); re-check on a second one.
- **Page** is one large script in `src/pages/index.astro` (state, filters, URL sync, rendering by hand with `el()`); filters live in `src/lib/filters.ts`, read/saved state in `read-state.ts` and `sync.ts`, muted blogs in `muted.ts` (synced through `/api/state`, migration 0012) and muted words in `muted-words.ts` (kept in the same set as `word:<text>`, so they sync with no new table; Tech posts only; `follow:<text>` entries are followed words: the post gets a Following label and the topic row a Following chip). Keys for the list (j/k/s/m/o) are in `keys.ts`. Sign-in (Google OAuth + D1) and AI summaries (`/api/summary` for a post, `/api/story-summary` for a News or Environment story, both signed-in only, sharing the daily limits; migration 0010 for stories) are optional and off until configured.

## Working here

- Secrets go in with `wrangler secret put`, never in `wrangler.jsonc` (ids and public client id there are fine). `AI_EVAL` must not be added to the file.
- `worker/README.md` says a push to `main` builds and deploys when Workers Builds is connected; check before assuming a push to `main` is safe or inert.
- Cloudflare-specific behaviour (cron, KV, AI, placement) cannot be run here; reproduce logic with the fakes in the `worker/src/*.test.ts` files (fake `KVNamespace`, fake `Ai`).
