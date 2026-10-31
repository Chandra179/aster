# News Trending: design

General news (world, politics, economy, finance) gets its own view, **News**, with a strip of the stories that two or more outlets covered in the last 48 hours. Trending and Research trends are unchanged. The numbers below were measured on 2026-10-31 from the live site and 21 public news feeds.

## Why it is not a copy of Trending

| | Engineering blogs | General news |
|---|---|---|
| Posts per source per day | ~0.4 | roughly 10–100 per feed |
| Posts the grouping sees | ~100 in 7 days | ~250 in 24 h, ~350 in 48 h (13 outlets) |
| Window | 7 days | 48 hours: feeds list only 1–2 days, and stories found stop growing after that |
| What ranks a story | blogs that covered it | each outlet counts once, by its newest post on the story, halving every 12 h (so many outlets writing now beat many writing yesterday), plus 10% for each extra country among the outlets (up to 3); a story whose newest post is over 36 h old is dropped |
| Name of a story | the phrase its titles share | the headline of its most central post (headlines share names like "Binance" that would name every story about them alike) |
| Topics | word rules, AI fallback | the section of the feed (World, Business, Politics); no classification |

Outlet breadth matters more than topic: six AI-only news feeds gave no story shared by two outlets, ten general tech feeds gave six (word-overlap stand-in, not embeddings). The two `kind: News` sources this replaced (MIT News AI, MIT Technology Review) are AI feeds, now `kind: Research`.

## Data lane

- `src/data/news-sources.json`: one entry per feed, with the `outlet` a story counts (BBC News World and Business are one outlet) and the `section`. Reuters has no public feed, AP answers 403, DW is RDF (the parser rejects it).
- **D1, not KV.** KV allows 1,000 writes a day for the whole site and the blog ingest already uses a large share; news is read every two minutes. `news_posts` (a row per post, vector as base64) and `news_feeds` (per-feed read state) are in `migrations/0005_news.sql`; rows older than 4 days are deleted on every run.
- **Fourth cron** `*/2 * * * *` (`NEWS_CRON`, `worker/src/news.ts`): reads the one feed that has waited longest (a quarter of its usual gap between posts, kept between 15 min and 2 h), stores posts of the last 48 h, embeds up to 20 posts that have no vector. A lap of the 24 feeds takes about 50 minutes. A feed that parses slowly gets its own `maxChars` in `news-sources.json` (Yonhap, 25 KB). Measured cold, the new feeds parse in 5–7.5 ms at 40 KB, no slower than the Guardian and New York Times feeds already running (6.4–7.5 ms on the same test). Feeds are decoded by `decodeFeed`, which reads UTF-16 as well as UTF-8 (Viet Nam News is UTF-16). Feeds are cut to 40 KB before parsing: Guardian and New York Times feeds took 8–10 ms to parse whole and about 3 ms cut, against 10 ms per run. Categorising is skipped (`FeedOptions` in `src/lib/feeds.ts`). The feed's `checked_at` is written first so a run killed by the CPU limit does not pick the same feed again.
- Needs `DB`, the Workers AI binding and `AI_CLASSIFY` `on`. `GET /api/news-status` says so from the settings alone, and the page shows the News chip only then.
- `GET /api/news` (posts of the last 48 h, and each feed's last read from `news_feeds` so the Sources list can tell a failing feed from a quiet one) and `GET /api/news-vectors`, edge-cached for 5 minutes like `/reads.json`. Two requests, so the list paints before the grouping. Neither is fetched until the News chip is opened (or an address asks for it), so `/reads.json` and the first paint are unchanged.

## Grouping

`src/lib/stories.ts`, the same code as for blogs, with `NEWS_STORIES`. The loop was rewritten for news volume: one block of unit vectors, no posts x posts table (each post keeps its 5 closest in a small sorted list; mean and spread from running sums), and the pairs of a story are worked out once. Output is identical to the old code on the live engineering and research data, at about 1.6–2x the speed (n=700: ~145 ms against ~230 ms on a desktop). Grouping runs in idle time and once per set of posts and vectors; the blog Trending grouping is memoised the same way.

## Settings are not tuned

`NEWS_STORIES` uses the engineering `Z_LINK` (3), `NEIGHBOURS` (5) and `Z_AVG` (3) as placeholders: news vectors could not be made while designing. To tune, after the cron has run for a few days:

```sh
curl -s https://aster.chan179.com/api/news         > news.json
curl -s https://aster.chan179.com/api/news-vectors > news-vectors.json
node --disable-warning=ExperimentalWarning --experimental-strip-types scripts/stories-now.ts --news news.json news-vectors.json --pairs
```

Write about 25 pairs that must (and must not) be one story into `worker/eval/news-stories.json` (same format as `worker/eval/stories.json`), set the three numbers from the z of those pairs, and record them in `stories.ts` as the engineering ones are.

## Known limits

- Wire copy (one agency story in several outlets) counts as several outlets.
- English only (the embedding model).
- No fallback to word counts: without vectors the strip is hidden and the list still shows.
- The grouping can run long on a slow phone with many posts; if it does, move it to a Web Worker (the CSP already allows a same-origin worker).
- Each outlet has a square 128 px icon under `public/logos/news/icons/`, drawn like the blog logos (a one-colour mask in `iconColor`, or as it is with `iconOriginal`) on the chips, story cards, post lines and in the Sources list. Tempo and Viet Nam News have none (their favicons carry a grey background) and show a letter disc. A news post has no Summarise button (its host is not on the summary allow-list).
- Xinhua's feed has not been updated since 2017, so it produces no posts in the 48 h window; it stays listed so it appears if the feed revives. Tempo's first feed (`rss.tempo.co/nasional`) was Indonesian and days old; the English one at `rss.tempo.co/` is current (renamed "Tempo · English" so it did not inherit the old feed's read state).
