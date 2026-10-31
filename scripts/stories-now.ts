// Prints what is trending by meaning, with the same code as the site (src/lib/stories.ts), from saved copies of the live
// files, so the settings can be tuned without the Worker:
//
//   curl -s https://aster.chan179.com/reads.json   > reads.json
//   curl -s https://aster.chan179.com/api/vectors  > vectors.json
//   node --disable-warning=ExperimentalWarning --experimental-strip-types scripts/stories-now.ts reads.json vectors.json
//
// Options: --z-link 3.5  --neighbours 5  --z-avg 3  (the settings in stories.ts), --pairs (also score worker/eval/stories.json:
// posts that must be one story, and posts that must not be).
import { readFileSync } from 'node:fs';
import sources from '../src/data/sources.json' with { type: 'json' };
import type { Source } from '../src/lib/feeds.ts';
import { isResearch } from '../src/lib/filters.ts';
import { decodeVector, ENGINEERING_STORIES, findStories, RESEARCH_STORIES, storyTrends, type StoryOptions } from '../src/lib/stories.ts';
import type { TrendItem } from '../src/lib/trending.ts';

const args = process.argv.slice(2);
const flag = (name: string) => {
  const at = args.indexOf(name);
  return at < 0 ? undefined : Number(args[at + 1]);
};
const [readsFile, vectorsFile] = args.filter((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'));
if (!readsFile || !vectorsFile) {
  console.error('usage: stories-now.ts reads.json vectors.json [--z-link N] [--neighbours N] [--z-avg N] [--pairs]');
  process.exit(1);
}
const items = (JSON.parse(readFileSync(readsFile, 'utf8')) as { items: TrendItem[] }).items;
const vectors = new Map(Object.entries((JSON.parse(readFileSync(vectorsFile, 'utf8')) as { vectors: Record<string, string> }).vectors).map(([l, v]) => [l, decodeVector(v)] as const));
const tune: StoryOptions = { zLink: flag('--z-link'), neighbours: flag('--neighbours'), zAvg: flag('--z-avg') };
for (const k of Object.keys(tune) as (keyof StoryOptions)[]) if (tune[k] === undefined) delete tune[k];
const now = Date.now();

const research = new Set((sources as Source[]).filter((s) => isResearch(s.kind)).map((s) => s.name));
const recent = items.filter((i) => now - Date.parse(i.date) < 7 * 86_400_000);
console.log(`${recent.length} posts in the last 7 days, ${recent.filter((i) => vectors.has(i.link)).length} with a vector`);
const byLink = new Map(items.map((i) => [i.link, i]));
for (const [name, group, unit, options] of [
  ['Engineering', items.filter((i) => !research.has(i.source)), 'blogs', ENGINEERING_STORIES],
  ['Research and news', items.filter((i) => research.has(i.source)), 'papers', RESEARCH_STORIES],
] as const) {
  console.log(`\n== ${name} ==`);
  const trends = storyTrends(group, vectors, now, { ...options, ...tune });
  if (!trends.length) console.log('Nothing is trending.');
  for (const t of trends) {
    console.log(`\n${t.phrase} · ${t.sources} ${unit} · ${t.links.length} posts`);
    for (const link of t.links.slice(0, 6)) console.log(`  ${byLink.get(link)!.source}: ${byLink.get(link)!.title}`);
  }
}

if (args.includes('--pairs')) {
  const cases = JSON.parse(readFileSync(new URL('../worker/eval/stories.json', import.meta.url), 'utf8')) as { name: string; same: boolean; posts: { source: string; title: string; link: string }[] }[];
  // The cases were written on a day, so score them against the posts of every blog together, as the page does for engineering.
  const all = findStories(items.filter((i) => !research.has(i.source)), vectors, now, { ...ENGINEERING_STORIES, ...tune, zLink: -Infinity, zAvg: -Infinity });
  const at = new Map(all.posts.map((p, i) => [p.link, i] as const));
  console.log('\n== labelled cases: z of each pair (above the z-link setting means joined) ==');
  for (const c of cases) {
    const zs: string[] = [];
    for (let a = 0; a < c.posts.length; a++) {
      for (let b = a + 1; b < c.posts.length; b++) {
        const i = at.get(c.posts[a]!.link);
        const j = at.get(c.posts[b]!.link);
        zs.push(i === undefined || j === undefined ? 'n/a' : all.z[i * all.posts.length + j]!.toFixed(1));
      }
    }
    console.log(`${c.same ? 'SAME' : 'DIFF'}  ${c.name.padEnd(28)} ${zs.join('  ')}`);
  }
}
