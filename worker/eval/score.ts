// Scores the word rules (src/lib/feeds/categories.ts) against the hand-labelled posts in labels.json, with no AI stage:
//   npm run eval:rules
// Run it before and after changing a word list; keep a change only if the exact-set score rises and no topic's recall falls.
// Add labelled posts when you add a topic or a source (about 20 per new topic), taken from live posts.
import { readFileSync } from 'node:fs';
import { categorize, topLevel } from '../../src/lib/feeds/categories.ts';

interface Label { source: string; title: string; summary: string; topics: string[] }
const read = (file: string) => JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'));
const labels: Label[] = read('./labels.json');
const label = Object.fromEntries((read('../../src/data/sources.json') as { name: string; category?: string }[]).map((s) => [s.name, s.category]));

const stages: Record<string, { n: number; main: number; exact: number }> = {};
const recall: Record<string, { n: number; found: number }> = {};
for (const l of labels) {
  const r = categorize({ tags: [], title: l.title, summary: l.summary }, label[l.source]);
  const got = topLevel(r.categories);
  const stage = (stages[r.by] ??= { n: 0, main: 0, exact: 0 });
  stage.n++;
  stage.main += Number(l.topics.includes(got[0]));
  stage.exact += Number(got.length === l.topics.length && got.every((c) => l.topics.includes(c)));
  for (const t of l.topics) {
    recall[t] ??= { n: 0, found: 0 };
    recall[t].n++;
    recall[t].found += Number(got.includes(t));
  }
}
const sum = (k: 'n' | 'main' | 'exact') => Object.values(stages).reduce((a, s) => a + s[k], 0);
const pct = (a: number, b: number) => `${Math.round((100 * a) / b)}%`;
console.log(`${labels.length} labelled posts: main topic right ${pct(sum('main'), sum('n'))}, exact set right ${pct(sum('exact'), sum('n'))}`);
for (const [by, s] of Object.entries(stages)) console.log(`  decided by ${by.padEnd(6)} ${String(s.n).padStart(3)} posts  main ${pct(s.main, s.n).padStart(4)}  exact ${pct(s.exact, s.n).padStart(4)}`);
console.log('recall per topic:');
for (const [t, r] of Object.entries(recall).sort((a, b) => b[1].n - a[1].n)) console.log(`  ${t.padEnd(22)} ${r.found}/${r.n}`);
