// Prints what is trending right now, using the same code as the site (src/lib/trending.ts).
//
//   node --disable-warning=ExperimentalWarning --experimental-strip-types scripts/trending-now.ts
//
// It downloads every built-in feed, so it needs a network that can reach the blogs. Add --json for machine-readable output.
// To use a saved copy of /reads.json instead (no network), pass --file reads.json.
import { readFileSync } from 'node:fs';
import sources from '../src/data/sources.json' with { type: 'json' };
import { parseFeed, USER_AGENT, type Source } from '../src/lib/feeds.ts';
import { trendingPhrases, type TrendItem } from '../src/lib/trending.ts';

const CONCURRENCY = 8;
const TIMEOUT_MS = 15_000;

async function load(source: Source): Promise<TrendItem[]> {
  if (!source.feedUrl) return [];
  const res = await fetch(source.feedUrl, { headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'follow' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return parseFeed(await res.text(), source.name, source.category).map((i) => ({
    source: i.source,
    title: i.title,
    link: i.link,
    date: i.date.toISOString(),
    summary: i.summary,
  }));
}

const items: TrendItem[] = [];
const failed: string[] = [];
const fileAt = process.argv.indexOf('--file');
if (fileAt > 0) {
  items.push(...(JSON.parse(readFileSync(process.argv[fileAt + 1]!, 'utf8')) as { items: TrendItem[] }).items);
} else {
  const queue = [...(sources as Source[])];
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      for (let source = queue.shift(); source; source = queue.shift()) {
        try {
          items.push(...(await load(source)));
        } catch (err) {
          failed.push(`${source.name} (${(err as Error).message})`);
        }
      }
    }),
  );
}
const sourceCount = new Set(items.map((i) => i.source)).size;

const trends = trendingPhrases(items, Date.now());
const byLink = new Map(items.map((i) => [i.link, i]));

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ posts: items.length, failed, trends: trends.map((t) => ({ ...t, posts: t.links.map((l) => byLink.get(l)) })) }, null, 2));
} else {
  console.log(`${items.length} posts from ${sourceCount} sources`);
  if (failed.length) console.log(`Unreachable: ${failed.join(', ')}`);
  if (!trends.length) console.log('\nNothing is trending.');
  for (const t of trends) {
    console.log(`\n${t.phrase} · ${t.sources} blogs · ${t.links.length} posts`);
    for (const link of t.links.slice(0, 6)) {
      const post = byLink.get(link)!;
      console.log(`  ${post.source}: ${post.title}`);
    }
  }
}
