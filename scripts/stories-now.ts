// Prints the News (or Environment) stories with the same code as the site (src/lib/stories.ts), from saved copies of the live
// endpoints, so the settings can be tuned without the Worker. Collect them a few days apart for a week of cases:
//
//   curl -s https://aster.chan179.com/api/news         > news.json
//   curl -s https://aster.chan179.com/api/news-vectors > news-vectors.json
//   node --disable-warning=ExperimentalWarning --experimental-strip-types scripts/stories-now.ts news.json news-vectors.json --pairs
//   node --disable-warning=ExperimentalWarning --experimental-strip-types scripts/stories-now.ts news.json news-vectors.json --sweep
//
// Options: --z-link 3.5  --neighbours 5  --z-avg 3  (the settings in stories.ts), --lane environment (the stories to print,
// default: news), --now latest (or an ISO date: take "now" from the saved copy, for a snapshot that is hours or days old; the
// posts must be inside the 48 hour window the site uses),
// --pairs (also score worker/eval/news-stories.json: the z of each labelled pair, then whether each case came out as labelled
// with the settings above; a case is checked in the lane its posts are in, so News and Environment are scored together),
// --sweep (score the cases and measure the stories for a grid of settings; give --z-link 2.5,3 --neighbours 5,8 --z-avg 3 to
// choose the grid). Set the numbers in stories.ts from those (see docs/news-trending-design.md).
import { readFileSync } from 'node:fs';
import { ago } from '../src/lib/news.ts';
import { decodeVector, findStories, NEIGHBOURS, NEWS_STORIES, storyTrends, Z_AVG, Z_LINK, type StoryOptions, type StoryResult } from '../src/lib/stories.ts';
import { judgeCase, score, shape, type CaseVerdict, type Shape, type StoryCase } from '../src/lib/stories-eval.ts';
import type { TrendItem } from '../src/lib/trending.ts';

const args = process.argv.slice(2);
const FLAGS = new Set(['--pairs', '--sweep']);
const flag = (name: string) => {
  const at = args.indexOf(name);
  return at < 0 ? undefined : args[at + 1];
};
// Words that follow a flag are its value, not a file.
const [newsFile, vectorsFile] = args.filter((a, i) => !a.startsWith('--') && !(args[i - 1]?.startsWith('--') && !FLAGS.has(args[i - 1]!)));
if (!newsFile || !vectorsFile) {
  console.error('usage: stories-now.ts news.json news-vectors.json [--lane environment] [--now latest] [--z-link N] [--neighbours N] [--z-avg N] [--pairs] [--sweep]');
  process.exit(1);
}
const lane = flag('--lane') ?? 'news';
const all = (JSON.parse(readFileSync(newsFile, 'utf8')) as { items: (TrendItem & { lane?: string })[] }).items;
const laneOf = new Map(all.map((i) => [i.link, i.lane ?? 'news'] as const));
const lanes = [...new Set(laneOf.values())];
const itemsOf = (l: string) => all.filter((i) => laneOf.get(i.link) === l);
const vectors = new Map(Object.entries((JSON.parse(readFileSync(vectorsFile, 'utf8')) as { vectors: Record<string, string> }).vectors).map(([l, v]) => [l, decodeVector(v)] as const));

const nowFlag = flag('--now');
const now = nowFlag === 'latest' ? Math.max(...all.map((i) => Date.parse(i.date)).filter(Number.isFinite)) : nowFlag ? Date.parse(nowFlag) : Date.now();
if (!Number.isFinite(now)) {
  console.error(`--now ${nowFlag} is not a date`);
  process.exit(1);
}
const windowMs = NEWS_STORIES.windowHours! * 3_600_000;
const recent = all.filter((i) => now - Date.parse(i.date) < windowMs && now - Date.parse(i.date) > -86_400_000);
console.log(`${recent.length} posts in the last ${NEWS_STORIES.windowHours} hours (${lanes.map((l) => `${recent.filter((i) => laneOf.get(i.link) === l).length} ${l}`).join(', ')}), ${recent.filter((i) => vectors.has(i.link)).length} with a vector`);
if (!recent.length) console.log('Nothing is inside the window: this copy is old. Add --now latest to take "now" from its newest post.');

const loadCases = () => JSON.parse(readFileSync(new URL('../worker/eval/news-stories.json', import.meta.url), 'utf8')) as StoryCase[];
// The lane a case belongs to: where its posts are in the saved copy (a case is written on a day, so its posts may be missing later).
const caseLane = (c: StoryCase) => c.posts.map((p) => laneOf.get(p.link)).find((l) => l !== undefined);

// The grouping of each lane with the given settings, the way the page does it.
const groupAll = (tuning: StoryOptions, windowHours?: number): Map<string, StoryResult> =>
  new Map(lanes.map((l) => [l, findStories(itemsOf(l), vectors, now, { ...NEWS_STORIES, ...tuning, ...(windowHours ? { windowHours } : {}) })] as const));
const judge = (cases: StoryCase[], results: Map<string, StoryResult>): (CaseVerdict | null)[] =>
  cases.map((c) => {
    const l = caseLane(c);
    return l === undefined ? null : judgeCase(c, results.get(l)!);
  });

const pct = (x: number) => `${Math.round(x * 100)}%`;
const scoreLine = (verdicts: (CaseVerdict | null)[]) => {
  const s = score(verdicts.filter((v): v is CaseVerdict => v !== null));
  return { s, text: `SAME ${s.same.whole}/${s.same.total} whole (${pct(s.same.share)} of posts together), DIFF ${s.diff.apart}/${s.diff.total} apart, judgement calls ${s.ambiguous.asLabelled}/${s.ambiguous.total} as labelled` };
};

if (args.includes('--sweep')) {
  const list = (name: string, fallback: number[]) => (flag(name) === undefined ? fallback : flag(name)!.split(',').map(Number));
  const zLinks = list('--z-link', [2.5, 3, 3.5]);
  const neighbours = list('--neighbours', [5, 8, 12]);
  const zAvgs = list('--z-avg', [2.5, 3, 3.5]);
  const cases = loadCases();
  console.log(`\n${cases.length} labelled cases, ${zLinks.length * neighbours.length * zAvgs.length} settings. * marks the settings in stories.ts. "share" is the part of a SAME case's posts that sit in one story;`);
  console.log('"biggest" is the most posts / outlets in one story: a setting that passes every case but has a huge story is gathering too much.\n');
  console.log('z-link  nbrs  z-avg |  SAME whole  share | DIFF apart | stories  posts in them  biggest');
  for (const zLink of zLinks) {
    for (const k of neighbours) {
      for (const zAvg of zAvgs) {
        const results = groupAll({ zLink, neighbours: k, zAvg });
        const { s } = scoreLine(judge(cases, results));
        const shapes: Shape[] = [...results.values()].map(shape);
        const stories = shapes.reduce((t, x) => t + x.stories, 0);
        const posts = shapes.reduce((t, x) => t + x.posts, 0);
        const big = shapes.reduce((w, x) => (x.biggestPosts > w.biggestPosts ? x : w));
        const mark = zLink === Z_LINK && k === NEIGHBOURS && zAvg === Z_AVG ? '*' : '';
        console.log(
          `${zLink.toFixed(2).padStart(6)}  ${String(k).padStart(4)}  ${zAvg.toFixed(2).padStart(5)} | ${`${s.same.whole}/${s.same.total}`.padStart(10)}  ${pct(s.same.share).padStart(5)} | ${`${s.diff.apart}/${s.diff.total}`.padStart(10)} | ${String(stories).padStart(7)}  ${String(posts).padStart(14)}  ${`${big.biggestPosts}/${big.biggestOutlets}`.padStart(7)} ${mark}`,
        );
      }
    }
  }
  process.exit(0);
}

const number = (name: string) => (flag(name) === undefined ? undefined : Number(flag(name)));
const tune: StoryOptions = { zLink: number('--z-link'), neighbours: number('--neighbours'), zAvg: number('--z-avg') };
for (const k of Object.keys(tune) as (keyof StoryOptions)[]) if (tune[k] === undefined) delete tune[k];

const items = itemsOf(lane);
const byLink = new Map(items.map((i) => [i.link, i]));
const trends = storyTrends(items, vectors, now, { ...NEWS_STORIES, ...tune });
if (!trends.length) console.log('Nothing is trending.');
for (const t of trends) {
  console.log(`\n${t.phrase} · ${t.sources} outlets · ${t.links.length} posts`);
  for (const link of t.links.slice(0, 6)) console.log(`  ${byLink.get(link)!.source}: ${byLink.get(link)!.title} (${ago(now, Date.parse(byLink.get(link)!.date))})`);
}

if (args.includes('--pairs')) {
  const cases = loadCases();
  // The cases were written on a day, so the z of their pairs is read against the posts of 14 days, with nothing cut off.
  const scored = groupAll({ ...tune, zLink: -Infinity, zAvg: -Infinity }, 24 * 14);
  console.log('\n== labelled cases: z of each pair (above the z-link setting means joined) ==');
  for (const c of cases) {
    const l = caseLane(c);
    const result = l === undefined ? undefined : scored.get(l);
    const at = new Map(result?.posts.map((p, i) => [p.link, i] as const));
    const zs: string[] = [];
    for (let a = 0; a < c.posts.length; a++) {
      for (let b = a + 1; b < c.posts.length; b++) {
        const i = at.get(c.posts[a]!.link);
        const j = at.get(c.posts[b]!.link);
        zs.push(!result || i === undefined || j === undefined ? 'n/a' : result.zOf(i, j).toFixed(1));
      }
    }
    console.log(`${c.same ? 'SAME' : 'DIFF'}  ${c.name.padEnd(42)} ${zs.join('  ')}`);
  }

  const setting = (name: string, fallback: number) => tune[name as keyof StoryOptions] ?? fallback;
  console.log(`\n== labelled cases: did they come out as labelled? (z-link ${setting('zLink', Z_LINK)}, neighbours ${setting('neighbours', NEIGHBOURS)}, z-avg ${setting('zAvg', Z_AVG)}) ==`);
  const verdicts = judge(cases, groupAll(tune));
  cases.forEach((c, k) => {
    const v = verdicts[k];
    const label = `${c.same ? 'SAME' : 'DIFF'}  ${c.name.padEnd(42)}`;
    if (!v || v.ok === null) {
      console.log(`n/a   ${label} ${v ? `only ${v.found} of its posts are in the window` : 'its posts are not in this copy'}`);
      return;
    }
    const mark = v.ambiguous ? '??  ' : v.ok ? 'ok  ' : 'FAIL';
    const what = c.same
      ? `${v.together}/${v.found} in one story${v.apart.length ? `; apart: ${v.apart.map((a) => `${a.source} (${a.story ? 'another story' : 'no story'})`).join(', ')}` : ''}`
      : v.ok
        ? 'kept apart'
        : 'MERGED into one story';
    console.log(`${mark}  ${label} ${what}`);
  });
  console.log(`\n${scoreLine(verdicts).text}`);
}
