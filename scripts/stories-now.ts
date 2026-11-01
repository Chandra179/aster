// Prints the News (or Environment) stories with the same code as the site (src/lib/stories.ts), from saved copies of the live
// endpoints, so the settings can be tuned without the Worker. Collect them a few days apart for a week of cases:
//
//   curl -s https://aster.chan179.com/api/news         > news.json
//   curl -s https://aster.chan179.com/api/news-vectors > news-vectors.json
//   node --disable-warning=ExperimentalWarning --experimental-strip-types scripts/stories-now.ts news.json news-vectors.json --pairs
//
// Options: --z-link 3.5  --neighbours 5  --z-avg 3  (the settings in stories.ts), --lane environment (default: news),
// --pairs (also score worker/eval/news-stories.json: posts that must be one story, and posts that must not be). Set
// NEWS_STORIES from those (see docs/news-trending-design.md).
import { readFileSync } from 'node:fs';
import { ago } from '../src/lib/news.ts';
import { decodeVector, findStories, NEWS_STORIES, storyTrends, type StoryOptions } from '../src/lib/stories.ts';
import type { TrendItem } from '../src/lib/trending.ts';

const args = process.argv.slice(2);
const flag = (name: string) => {
  const at = args.indexOf(name);
  return at < 0 ? undefined : args[at + 1];
};
// Words that follow a flag are its value, not a file.
const [newsFile, vectorsFile] = args.filter((a, i) => !a.startsWith('--') && !(args[i - 1]?.startsWith('--') && args[i - 1] !== '--pairs'));
if (!newsFile || !vectorsFile) {
  console.error('usage: stories-now.ts news.json news-vectors.json [--lane environment] [--z-link N] [--neighbours N] [--z-avg N] [--pairs]');
  process.exit(1);
}
const lane = flag('--lane') ?? 'news';
const all = (JSON.parse(readFileSync(newsFile, 'utf8')) as { items: (TrendItem & { lane?: string })[] }).items;
const items = all.filter((i) => (i.lane ?? 'news') === lane);
const vectors = new Map(Object.entries((JSON.parse(readFileSync(vectorsFile, 'utf8')) as { vectors: Record<string, string> }).vectors).map(([l, v]) => [l, decodeVector(v)] as const));
const number = (name: string) => (flag(name) === undefined ? undefined : Number(flag(name)));
const tune: StoryOptions = { zLink: number('--z-link'), neighbours: number('--neighbours'), zAvg: number('--z-avg') };
for (const k of Object.keys(tune) as (keyof StoryOptions)[]) if (tune[k] === undefined) delete tune[k];
const now = Date.now();

const recent = items.filter((i) => now - Date.parse(i.date) < NEWS_STORIES.windowHours! * 3_600_000);
console.log(`${recent.length} ${lane} posts in the last 48 hours, ${recent.filter((i) => vectors.has(i.link)).length} with a vector`);
const byLink = new Map(items.map((i) => [i.link, i]));
const trends = storyTrends(items, vectors, now, { ...NEWS_STORIES, ...tune });
if (!trends.length) console.log('Nothing is trending.');
for (const t of trends) {
  console.log(`\n${t.phrase} · ${t.sources} outlets · ${t.links.length} posts`);
  for (const link of t.links.slice(0, 6)) console.log(`  ${byLink.get(link)!.source}: ${byLink.get(link)!.title} (${ago(now, Date.parse(byLink.get(link)!.date))})`);
}

if (args.includes('--pairs')) {
  const cases = JSON.parse(readFileSync(new URL('../worker/eval/news-stories.json', import.meta.url), 'utf8')) as { name: string; same: boolean; posts: { source: string; title: string; link: string }[] }[];
  // The cases were written on a day, so score them against the posts of every source together, as the page does.
  const scored = findStories(items, vectors, now, { ...NEWS_STORIES, ...tune, zLink: -Infinity, zAvg: -Infinity, windowHours: 24 * 14 });
  const at = new Map(scored.posts.map((p, i) => [p.link, i] as const));
  console.log('\n== labelled cases: z of each pair (above the z-link setting means joined) ==');
  for (const c of cases) {
    const zs: string[] = [];
    for (let a = 0; a < c.posts.length; a++) {
      for (let b = a + 1; b < c.posts.length; b++) {
        const i = at.get(c.posts[a]!.link);
        const j = at.get(c.posts[b]!.link);
        zs.push(i === undefined || j === undefined ? 'n/a' : scored.zOf(i, j).toFixed(1));
      }
    }
    console.log(`${c.same ? 'SAME' : 'DIFF'}  ${c.name.padEnd(28)} ${zs.join('  ')}`);
  }
}
