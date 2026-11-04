# What should I read next?

The story dialog in News, Environment and Invention helps readers choose another report and inspect differences in emphasis. It compares **headlines and stored RSS excerpts**, not full articles.

## Reader experience

- The entry button and dialog ask **What should I read next?** A short purpose statement explains that the guide helps find additional details and see what publishers highlight.
- A visible **Starting report** defines the comparison. It is the article matching the story headline, or the selector's most central available report if that headline is filtered out. It has an explicit full-article link.
- **What else can I learn?** selects up to two reports whose available text supplies a useful detail beyond the starting headline and preview. Cards explain the reading benefit in plain language (for example, “Read about the costs”), show the supporting publisher text and provide a **Read article** link.
- **What does each report focus on?** expresses each focus label as a sentence about the selected headline or preview. The publisher's complete wording is available in a native disclosure. The underlying focus labels remain Impact, Cost, Response, Timing, Implementation, Evidence, Background or Attributed claim; the model/API are unchanged.
- Desktop cards sit in two columns; mobile cards stack. The close control remains visible while scrolling. Full timestamps are available on the relative-time labels. **Browse the original articles** opens the secondary report browser instead of showing a second set of report cards immediately.
- Every selection shows the whole original headline or RSS excerpt, its outlet, link and publication time. Opening an original updates normal read state.
- The model does not write explanations, quotations or links. It selects a source id, an existing text field and a permitted label. This preserves the available text's negation and attribution, but **does not prove the label or claimed novelty is correct**. RSS descriptions themselves may already be truncated.
- No political-bias scores, truth verdicts, factual agreement/conflict or claims that an entire article omitted something. Attributed claim refers to a statement attributed to a speaker, not the outlet's endorsement. Factual disagreement detection is deferred pending a separate evaluation.
- Missing, repetitive, unrelated, invalid or unavailable analyses leave the original reports usable. Two useful descriptions are required before invoking AI. The selected reference remains fixed when the reader swaps the original-report cards.

## API and persistence

`POST /api/story-coverage { links, baseline, make? }` accepts 2–30 HTTP(S) links, including the reference. Same-origin checks and a bounded body apply. Titles/descriptions in a caller's request are ignored. All links must still exist in `news_posts`, be in one lane and be less than 48 hours old. Each outlet counts once by its newest selected report.

Opening the dialog sends `make:false` to reuse saved insights. This lookup, including shared cached results, is available anonymously. An explicit `make:true` requires the existing signed-in session; no generation happens merely from opening a story or the dialog. No additional OAuth scopes or secrets are introduced.

The reference plus up to five other outlets are selected with the existing lexical centrality/diversity selector. That selector is a cheap candidate filter, **not a semantic novelty test**. The model judges potential additions and focus. The summary selector is unchanged. Titles are bounded at 200 characters, descriptions at 400 (currently the feed parser stores at most 200), with the existing summary model and 400-token reply limit. There are no article fetches or extra embeddings.

`src/lib/coverage-insights.ts` validates selectors, drops unknown fields/labels/sources, repeated sources, sparse evidence and obvious lexical copies. A difference requires at least two sources with different focus labels and different evidence. These are structural/duplicate checks, not entailment verification.

Migration `0013_coverage_analysis.sql` adds:

- `coverage_analysis`: a content-addressed result or a two-minute pending lease. Keys include the analyzed source snapshots, reference order, reviewed outlet count, model and prompt version. Changed analyzed text invalidates the result; there is no loose story-overlap reuse. Results, including abstentions, last a day; provider failures last 15 minutes. The response returns the exact source snapshots the selectors address.
- `coverage_usage`: a secondary daily site counter. Stale counters and expired cache records are cleaned during generation.

Concurrent misses for the same key acquire one atomic lease. Other callers receive 202 and Retry-After; the UI offers a manual retry, with no background polling or repeated generation. A crashed invocation's lease can expire and be retried. In-flight dialog responses are discarded after closure, navigation or a newer request.

## Budget

Generation is gated by the existing `SUMMARY=on`, AI and D1 bindings. Each attempted AI call takes **one unit from the existing user and site `summary_usage` quotas**, shared with post/story summaries. Coverage also has a hard ceiling of **20 attempted analyses per UTC day for the whole site**, in `COVERAGE_SITE_DAY`. This is a subset of existing capacity, not a new allowance. Cached results, sparse-input fallbacks and lookups cost no AI. There is no automatic generation, automatic retry or model fallback.

Invalid replies and provider exceptions retain the charge: a failed remote request may still consume neurons. A request refused before AI does not spend capacity. The model input comes only from D1 and has fixed size bounds. Analysis requires one existing summary-model call and writes no KV entries.

These call caps bound this feature's contribution; they are not a provider-wide neuron meter. Existing classification, embedding and summary jobs have independent budgets (see architecture §5). The existing application already notes that their combined theoretical ceilings can exceed the free allowance. This change does not raise those ceilings. Validate aggregate Workers AI usage in Cloudflare before claiming a guaranteed free-tier envelope; no paid plan, new provider or increased allowance is configured here.

## Validation and release

Apply migrations before deploying the new Worker:

```sh
npx wrangler d1 migrations apply engineering-blog --local -c worker/wrangler.jsonc
# Production, during an explicitly authorized deployment:
npx wrangler d1 migrations apply engineering-blog --remote -c worker/wrangler.jsonc
```

The existing `make deploy` already applies migrations before deploying. See `worker/README.md` for Workers Builds commands. No production migration or deployment is performed by implementing this feature.

Automated checks:

```sh
npm test
ASTRO_TELEMETRY_DISABLED=1 npm run build
REQUIRE_BROWSER=1 npm run test:page
```

Tests use actual SQLite migrations and injected AI replies. They cover content invalidation, concurrent generation, authentication, body limits, quotas, failure charging, preserved evidence, original links, mobile layout and stale responses. They establish implementation behavior, **not live-model insight accuracy**.

Before broad release, collect representative real clusters in all three lanes, spanning sparse text, paraphrases, syndicated copies, time updates, unlike scopes/units, wrong clusters and genuine additional details. Manually label reference-relative additions and passage-supported focus on one set; evaluate on separate stories. Track:

1. The proportion of suggested additions actually supported and additional to the reference.
2. The proportion of focus labels supported by the selected complete field.
3. The proportion of stories producing at least one useful insight, alongside abstention frequency.
4. Whether readers choose a useful second report more successfully than with ordinary outlet links.
5. Actual input/output usage, latency and aggregate daily neuron consumption.

Model-generated confidence is not an accuracy measurement. The current environment has no Cloudflare AI credentials; live inference and this real-story evaluation remain unverified. Keep the conservative fallbacks and do not interpret source-link validation as factual verification.

## Method references

- [MMR implementation](https://github.com/langchain-ai/langchain/blob/master/libs/core/langchain_core/vectorstores/utils.py): relevance-versus-redundancy ranking. Aster retains its inexpensive existing lexical selector rather than introducing additional inference to rank six candidates.
- [ALCE](https://github.com/princeton-nlp/ALCE): citation quality and correctness are separate evaluation dimensions.
- [Media Frames Corpus](https://github.com/dallascard/media_frames_corpus): passage-level framing annotations; its domains do not establish accuracy on Aster's lanes.
- [ANLI](https://github.com/facebookresearch/anli): difficult inference cases relevant to a future, separately evaluated disagreement capability.
