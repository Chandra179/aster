# Design: Workers AI fallback for post categories

Status: built and on in production (`AI_CLASSIFY` is `"on"` in `wrangler.jsonc`; it stays a flag so it can be switched off). This is the design as first written, kept for the reasoning; the numbers in it (test counts, the "5" topics in §3) were not updated, and `architecture.md` §5 is current. Where the text below says "calibration", this is now automatic: the Worker builds the topic centres itself (section 4.2) and `/api/ai-status` reports how well they work.

## 1. Goal

Today each post gets up to two of six fixed topics (AI and ML, Infrastructure, Security, Data, Languages, Web and Mobile) from word lists, scored over the post's tags, title and summary (`src/lib/feeds/categories.ts`). When no word matches, or only one weak word does, the post falls back to its blog's label, which is often wrong.

Add a second stage: for those low-confidence posts only, ask a small Workers AI embedding model which topic the post is closest to. The rules stay the first and the fallback path.

### Non-goals
- No new chips: the topic list stays fixed, so a model can never invent a category.
- No classification of every post, and no full-text reading.
- No user-facing setting; this is invisible except that fewer posts land under the wrong chip.
- No categorising of "My feeds" posts (unchanged).

## 2. Current state (what this builds on)

- `worker/src/feeds/ingest.ts` runs on a cron every 5 minutes, fetches one blog per run, merges new posts into per-source archives and writes the whole state (`aggregate`) to KV in one put.
- `parseFeed` (`src/lib/feeds/feeds.ts`) calls `categorize()` per post; result is stored as `StoredItem.categories` (a legacy `category` string may exist on old posts).
- `/reads.json` is served by the Worker straight from that state; the page filters by `categories`.
- Free plan limits that shape everything: 10 ms CPU per invocation, 50 subrequests per request, one blog per cron run.

## 3. Overview

```
cron (every 5 min)
  └─ runIngest
       ├─ fetchFeed(source) ──► parseFeed ──► categorize() ──► rules result + confidence
       ├─ pick new posts whose confidence is low         (never already-classified ones)
       ├─ if AI enabled and budget left:
       │     one batched call: env.AI.run(embedding model, texts)   ← 1 subrequest
       │     compare each vector with the cached topic vectors (cosine)
       │     decide topics, or keep the blog label if too far from all
       └─ merge into archive ──► single KV put (as today)
```

The page and `/reads.json` do not change shape beyond one new optional field.

## 4. Components

### 4.1 Confidence from the rules (`src/lib/feeds/categories.ts`)
`categorize()` returns, besides the categories, the top score. A post is low-confidence when no topic matched or the top score is below `LOW_SCORE` (starting value 3, which is one tag match, or one title match plus one summary match). The value is tuned in section 8.

### 4.2 Topic centres (`worker/src/ai/ai-topics.ts`, `worker/src/ai/ai-classify.ts`)
Instead of hand-written descriptions, each topic's "centre" is the average embedding of real example posts.
- Examples: stored posts the rules were sure about (`by: 'rules'`) that have exactly one topic, newest first, at most 8 per blog and 40 per topic, so one blog cannot dominate. A topic needs at least 8 examples to get a centre.
- Built by the cron once enough examples exist (`ensureTopics`), with one batched AI call per 50 texts, and cached in KV under `topics:v2`. It makes no AI call while examples are too few. It is rebuilt after 14 days or when the model changes; a failed build is retried after an hour. A topic that had too few examples at build time is added by a rebuild at most once an hour.
- Quality check, automatic: each example is tested against centres that do not include itself ("leave one out"). `agreement` is the share that land on their own topic. If it is below 0.6, or fewer than two topics have centres, `ready` is false and the AI stage stays off.
- `minSim` is the lowest own-topic similarity among the best 95% of examples. A post below it for every topic keeps its blog label.

### 4.3 Classifier (`worker/src/ai/ai-classify.ts`)
`makeClassifier(env)` embeds up to 20 posts in one call, takes the nearest centre by cosine similarity, adds the second topic when it is within 0.04 of the first (and above `minSim`), and returns nothing for the rest. It never throws; on any problem the rules' answer stays. Only `AI_CLASSIFY="on"` plus the `AI` binding enables it.

### 4.4 Which posts go to the AI (`worker/src/feeds/ingest.ts`)
- Only posts that came out of this run's fetch and are low-confidence.
- Only posts not already stored with `by: 'ai'`. Posts stored with `by: 'label'` (blog-label fallback) are retried on a later fetch if budget allows, so a quota miss today is not permanent.
- At most `AI_BATCH` per run; the rest wait for the next fetch of that blog.

### 4.5 Budget guard
Workers AI free allowance is 10,000 Neurons a day. A post is about 100 tokens, so about 184 Neurons at the listed rate for `bge-small-en-v1.5` (1,841 Neurons per million tokens, not yet confirmed on Cloudflare's own page). Estimated usage is kept inside the existing state: `aiUsage: { day: 'YYYY-MM-DD', tokens: n }`, so no extra KV writes. Tokens are estimated as characters / 4. The Worker stops calling the AI once the estimate reaches `AI_DAILY_TOKEN_CAP` (about 60% of the allowance, as headroom for estimate error). Cloudflare's own refusal after the real limit is handled like any other error.

## 5. Data model changes

`StoredItem` (worker) and the page's `Item` get:
- `by?: 'rules' | 'weak' | 'label' | 'ai'` — which stage decided the categories: a clear rules match, a weak rules match (below score 3), only the blog's label, or the AI stage. Absent on older posts.

State gets `aiUsage` (above). `CACHE_VERSION` is bumped so blogs are re-read and re-classified. `/reads.json` gains `by` per item; the page ignores it.

## 6. Configuration

- `worker/wrangler.jsonc`: add `"ai": { "binding": "AI" }`; add a var `AI_CLASSIFY` set to `"off"` at first.
- `Env.AI` is optional, so tests, local runs and a missing binding all simply skip the stage.
- No secrets and no API key. Workers Builds deploys the binding with the next push.

## 7. Failure modes

| Situation | Behaviour |
|---|---|
| Binding absent or `AI_CLASSIFY` off | Stage skipped; today's behaviour. |
| Daily budget estimate reached | Stage skipped for the day; posts keep the blog label and `by: 'label'`. |
| AI call fails or times out | Whole batch keeps the rules result; error logged once per run. |
| Model returns a wrong-length vector | Treated as a failure. |
| Every topic below `MIN_SIM` | Post keeps the blog label. |
| Topic vector cache missing | Rebuilt in the same call; if that fails, stage skipped. |

The page never waits on the AI: classification happens in the cron, and the page only reads stored results.

## 8. Thresholds

`LOW_SCORE` (3), `MARGIN` (0.04), the 0.6 agreement floor and the example limits are constants chosen up front. `minSim` is computed from the examples each time the centres are built. Read the result at `/api/ai-status`: `ready`, `agreement`, `minSim`, examples per topic and any error. Calibration against a second model: set `AI_MODEL` to its id, wait for the next build, and compare `agreement`.

## 9. Tests

- Unit tests with a fake `AI` that returns fixed vectors: decision rule (top, close second, below `MIN_SIM`), batching, cap per run.
- `runIngest` tests: stage skipped when the binding is absent or the flag is off; failure leaves rules results; budget stops calls; `by: 'label'` posts are retried; no AI call for already-classified posts.
- The tests that existed then stay green.

## 10. Rollout

1. Deploy with `AI_CLASSIFY="off"`; check nothing changes on the live site. Posts are re-read over the next hours and gain `by`.
2. Set `AI_CLASSIFY` to `"on"` (Cloudflare dashboard, Variables, or the value in `worker/wrangler.jsonc`). After the next cron runs, open `/api/ai-status` and check `ready` and `agreement`.
3. Watch Worker logs for a few runs: CPU time under 10 ms, usage estimate, number of posts sent.
4. Roll back by setting the flag to `"off"`; no data migration needed because `by` is optional.

## 11. Open questions for review

1. **Model and price:** `bge-small-en-v1.5` at 1,841 Neurons per million tokens comes from a mirror of the docs. Confirm on Cloudflare's models and pricing pages.
2. **CPU accounting:** does time spent awaiting `env.AI.run` count toward the 10 ms CPU limit? Expected not, but it must be measured in step 3 of the rollout.
3. **Cron limits on the Free plan:** not confirmed; the batch size (20) and one call per run were chosen to stay small.
4. **English only:** `bge-small-en` is English. Posts in other languages would mostly fall below `MIN_SIM` and keep the blog label. Acceptable?
5. **Descriptions:** are five one-sentence topic descriptions enough, or should each topic have several example phrases averaged together?
6. **Alternative:** a small text-classification or zero-shot model instead of embeddings. Simpler wording, but heavier per call and less predictable. Embeddings are recommended.

## Priors and measuring (added after auditing live data)
The AI used to replace the rules' weak answer and ignore the blog's own topic, which gave wrong answers ("Gemini 3.7 Flash" as Infrastructure, Go posts as Web). `decide` now adds a small bonus (`TUNING` in `ai-topics.ts`) to the topics the rules found for a weak post and to the blog's `category`, so the AI overrides them only when clearly better, and "AI and ML" (the hub topic) is only added as a second topic when a prior names it. Strong words in `categories.ts` make a single unmistakable title word a clear rules match.

`GET /api/ai-eval` (only while the `AI_EVAL` var is `"on"`) embeds the hand-labelled posts in `worker/eval/labels.json` and scores variants of the method: share with a correct main topic and share with exactly the right topics. Labels were written by Claude from live posts and should be spot-checked; summaries are shortened. The endpoint is unauthenticated and spends AI budget on every request, so `AI_EVAL` is not set in `wrangler.jsonc`; set it in the dashboard only while measuring, and remove it afterwards. `npm run eval:rules` scores the rules offline without it.
