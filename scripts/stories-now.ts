// Prints what is trending by meaning, with the same code as the site (src/lib/stories.ts), from saved copies of the live
// files, so the settings can be tuned without the Worker:
//
//   curl -s https://aster.chan179.com/reads.json   > reads.json
//   curl -s https://aster.chan179.com/api/vectors  > vectors.json
//   node --disable-warning=ExperimentalWarning --experimental-strip-types scripts/stories-now.ts reads.json vectors.json
//
// Options: --z-link 3.5  --neighbours 5  --z-avg 3  (the settings in stories.ts), --pairs (also score worker/eval/stories.json:
// posts that must be one story, and posts that must not be).
//
// --news does the same for General news (src/lib/news.ts), from saved copies of its two endpoints, and scores
// worker/eval/news-stories.json with --pairs. Collect those a few days apart for a week of cases, and set NEWS_STORIES
// from them:
//
//   curl -s https://aster.chan179.com/api/news         > news.json
//   curl -s https://aster.chan179.com/api/news-vectors > news-vectors.json
//   node --disable-warning=ExperimentalWarning --experimental-strip-types scripts/stories-now.ts --news news.json news-vectors.json --pairs
import { readFileSync } from 'node:fs';
import sources from '../src/data/sources.json' with { type: 'json' };
import type { Source } from '../src/lib/feeds.ts';
import { isResearch } from '../src/lib/filters.ts';
import { ago } from '../src/lib/news.ts';
import { decodeVector, ENGINEERING_STORIES, findStories, NEWS_STORIES, RESEARCH_STORIES, storyTrends, type StoryOptions } from '../src/lib/stories.ts';
import type { TrendItem } from '../src/lib/trending.ts';

const args = process.argv.slice(2);
const flag = (name: string) => {
  const at = args.indexOf(name);
  return at < 0 ? undefined : Number(args[at + 1]);
};
const news = args.includes('--news');
// Words that follow a flag that takes a number are its value, not a file.
const [readsFile, vectorsFile] = args.filter((a, i) => !a.startsWith('--') && !(args[i - 1]?.startsWith('--') && args[i - 1] !== '--news' && args[i - 1] !== '--pairs'));
if (!readsFile || !vectorsFile) {
  console.error('usage: stories-now.ts [--news] reads.json vectors.json [--z-link N] [--neighbours N] [--z-avg N] [--pairs]');
  process.exit(1);
}
const items = (JSON.parse(readFileSync(readsFile, 'utf8')) as { items: TrendItem[] }).items;
const vectors = new Map(Object.entries((JSON.parse(readFileSync(vectorsFile, 'utf8')) as { vectors: Record<string, string> }).vectors).map(([l, v]) => [l, decodeVector(v)] as const));
const tune: StoryOptions = { zLink: flag('--z-link'), neighbours: flag('--neighbours'), zAvg: flag('--z-avg') };
for (const k of Object.keys(tune) as (keyof StoryOptions)[]) if (tune[k] === undefined) delete tune[k];
const now = Date.now();

const research = new Set((sources as Source[]).filter((s) => isResearch(s.kind)).map((s) => s.name));
const recent = items.filter((i) => now - Date.parse(i.date) < (news ? NEWS_STORIES.windowHours! : 7 * 24) * 3_600_000);
console.log(`${recent.length} posts in the ${news ? 'last 48 hours' : 'last 7 days'}, ${recent.filter((i) => vectors.has(i.link)).length} with a vector`);
const byLink = new Map(items.map((i) => [i.link, i]));
const groups = news
  ? ([['News', items, 'outlets', NEWS_STORIES]] as const)
  : ([
      ['Engineering', items.filter((i) => !research.has(i.source)), 'blogs', ENGINEERING_STORIES],
      ['Research', items.filter((i) => research.has(i.source)), 'papers', RESEARCH_STORIES],
    ] as const);
for (const [name, group, unit, options] of groups) {
  console.log(`\n== ${name} ==`);
  const trends = storyTrends(group, vectors, now, { ...options, ...tune });
  if (!trends.length) console.log('Nothing is trending.');
  for (const t of trends) {
    console.log(`\n${t.phrase} · ${t.sources} ${unit} · ${t.links.length} posts`);
    for (const link of t.links.slice(0, 6)) console.log(`  ${byLink.get(link)!.source}: ${byLink.get(link)!.title}${news ? ` (${ago(now, Date.parse(byLink.get(link)!.date))})` : ''}`);
  }
}

if (args.includes('--pairs')) {
  const file = news ? '../worker/eval/news-stories.json' : '../worker/eval/stories.json';
  const cases = JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8')) as { name: string; same: boolean; posts: { source: string; title: string; link: string }[] }[];
  // The cases were written on a day, so score them against the posts of every source together, as the page does.
  const base = news ? { ...NEWS_STORIES } : { ...ENGINEERING_STORIES };
  const all = findStories(news ? items : items.filter((i) => !research.has(i.source)), vectors, now, { ...base, ...tune, zLink: -Infinity, zAvg: -Infinity, ...(news ? { windowHours: 24 * 14 } : {}) });
  const at = new Map(all.posts.map((p, i) => [p.link, i] as const));
  console.log('\n== labelled cases: z of each pair (above the z-link setting means joined) ==');
  for (const c of cases) {
    const zs: string[] = [];
    for (let a = 0; a < c.posts.length; a++) {
      for (let b = a + 1; b < c.posts.length; b++) {
        const i = at.get(c.posts[a]!.link);
        const j = at.get(c.posts[b]!.link);
        zs.push(i === undefined || j === undefined ? 'n/a' : all.zOf(i, j).toFixed(1));
      }
    }
    console.log(`${c.same ? 'SAME' : 'DIFF'}  ${c.name.padEnd(28)} ${zs.join('  ')}`);
  }
}
