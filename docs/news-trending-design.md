# News Trending: design

General news (world, politics, economy, finance) gets its own view, **News**, with a strip of the stories that two or more outlets covered in the last 48 hours. (Blog and research Trending, which this was first built beside, has since been removed.) The numbers below were measured on 2026-10-31 from the live site and 21 public news feeds.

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
- **Third cron** `*/2 * * * *` (`NEWS_CRON`, `worker/src/news.ts`): reads the one feed that has waited longest (a quarter of its usual gap between posts, kept between 15 min and 2 h), stores posts of the last 48 h, embeds up to 20 posts that have no vector. A lap of the 24 feeds takes about 50 minutes. A feed that parses slowly gets its own `maxChars` in `news-sources.json` (Yonhap, 25 KB). Measured cold, the new feeds parse in 5–7.5 ms at 40 KB, no slower than the Guardian and New York Times feeds already running (6.4–7.5 ms on the same test). Feeds are decoded by `decodeFeed`, which reads UTF-16 as well as UTF-8 (Viet Nam News is UTF-16). Feeds are cut to 40 KB before parsing: Guardian and New York Times feeds took 8–10 ms to parse whole and about 3 ms cut, against 10 ms per run. Categorising is skipped (`FeedOptions` in `src/lib/feeds.ts`). The feed's `checked_at` is written first so a run killed by the CPU limit does not pick the same feed again.
- Needs `DB`, the Workers AI binding and `AI_CLASSIFY` `on`. `GET /api/news-status` says so from the settings alone, and the page shows the News chip only then.
- `GET /api/news` (posts of the last 48 h, and each feed's last read from `news_feeds` so the Sources list can tell a failing feed from a quiet one) and `GET /api/news-vectors`, edge-cached for 5 minutes like `/reads.json`. Two requests, so the list paints before the grouping. Neither is fetched until the News chip is opened (or an address asks for it), so `/reads.json` and the first paint are unchanged.

## Grouping

`src/lib/stories.ts` with `NEWS_STORIES` (it first served blog Trending too, which has since been removed). The loop was rewritten for news volume: one block of unit vectors, no posts x posts table (each post keeps its 5 closest in a small sorted list; mean and spread from running sums), and the pairs of a story are worked out once. The output matched the old code on the live blog data, at about 1.6–2x the speed (n=700: ~145 ms against ~230 ms on a desktop). Grouping runs in idle time and once per set of posts and vectors.

## Settings are not tuned

`NEWS_STORIES` uses the `Z_LINK` (3), `NEIGHBOURS` (5) and `Z_AVG` (3) as placeholders: news vectors could not be made while designing. To tune, after the cron has run for a few days:

```sh
curl -s https://aster.chan179.com/api/news         > news.json
curl -s https://aster.chan179.com/api/news-vectors > news-vectors.json
node --disable-warning=ExperimentalWarning --experimental-strip-types scripts/stories-now.ts news.json news-vectors.json --pairs
node --disable-warning=ExperimentalWarning --experimental-strip-types scripts/stories-now.ts news.json news-vectors.json --sweep
```

`worker/eval/news-stories.json` is a list of `{ name, same, posts: [{ source, title, link }] }` (plus `ambiguous: true` for a call that could go either way: it is reported, not scored). The API serves only about 48 hours, so the cases are tied to the snapshot they were written on; add `--now latest` to run an old snapshot. `--pairs` prints the z of each labelled pair, then whether each case came out as labelled (all its posts in one story, or no story holding two of the posts that must be apart), with the settings in `stories.ts` or the ones given. `--sweep` does that for a grid of settings (`--z-link 2.5,3 --neighbours 5,8 --z-avg 3` narrows it) and adds how many stories there are and how big the biggest is, because a setting can pass every case by gathering too much. Aim for the lowest `Z_LINK` where every SAME case is whole and every DIFF case is apart, with a margin on both sides, then check the biggest story did not grow. Record the numbers in `stories.ts` once they are settled.

### First measurement (1 Nov 2026, 695 News posts, 14 cases)

- z of the 66 pairs inside the 7 News SAME cases: median 5.3, 63 of 66 at 3 or more. The three below 3 are all in the Germany case (2.5, 2.8, 1.8): two angles on one event ("Gen Z" protest, looting), joined through the Al Jazeera post that covers both.
- z of the DIFF pairs: 0.1 to 2.2 for the four clear ones (Oleshky vs Patriot sale, both the Ukraine war, is the highest at 2.2). Two judgement calls: France vs Germany protests (2.0) and El Nino Hong Kong vs Bolivia (3.3, marked `ambiguous`; a theme across countries, and splitting it would need `Z_LINK` above 3.3, which cuts the Oleshky case at 3.2).
- So `Z_LINK` 3 sits between the clear DIFF pairs and the SAME pairs, but the margin on the SAME side is only 0.2 (Oleshky 3.2) and it was measured on 6 negatives; `NEIGHBOURS` and `Z_AVG` need the `--sweep` table.
- The same article under several URLs from one outlet is common (the New York Times lists some stories 3 times: `/world/`, `/todayspaper/`, a video page), and each copy takes a place in the 5 closest posts of its siblings. Whether that matters is what the `NEIGHBOURS` rows of the sweep will say.

## Known limits

- Wire copy (one agency story in several outlets) counts as several outlets.
- English only (the embedding model).
- No fallback to word counts: without vectors the strip is hidden and the list still shows.
- The grouping can run long on a slow phone with many posts; if it does, move it to a Web Worker (the CSP already allows a same-origin worker).
- Each outlet has a square 128 px icon under `public/logos/news/icons/`, drawn like the blog logos (a one-colour mask in `iconColor`, or as it is with `iconOriginal`) on the chips, story cards, post lines and in the Sources list. Tempo and Viet Nam News have none (their favicons carry a grey background) and show a letter disc. A news post has no Summarise button (its host is not on the summary allow-list).
- Xinhua's feed has not been updated since 2017, so it produces no posts in the 48 h window; it stays listed so it appears if the feed revives. Tempo's first feed (`rss.tempo.co/nasional`) was Indonesian and days old; the English one at `rss.tempo.co/` is current (renamed "Tempo · English" so it did not inherit the old feed's read state).
