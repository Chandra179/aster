import { categorize } from '../../../src/lib/feeds/categories.ts';
import { decide, TUNING, type Prior, type Tuning } from './ai-topics.ts';
import { embed, loadTopics, modelOf, postText, type AiEnv } from './ai-classify.ts';

// A hand-labelled post (worker/eval/labels.json): the topics a person would give it, main one first.
export interface Label {
  source: string;
  title: string;
  summary: string;
  topics: string[];
}

// Which posts the AI may decide: none, every post, only those the rules were unsure about (what the cron does), or only
// those the rules found nothing for.
type Scope = 'none' | 'all' | 'unsure' | 'label';

interface Variant {
  name: string;
  scope: Scope;
  rules: boolean;
  source: boolean;
  tuning: Tuning;
}

const inScope = (scope: Scope, by: string) => scope === 'all' || (scope === 'unsure' && by !== 'rules') || (scope === 'label' && by === 'label');

const withBonus = (bonus: number, extra: Partial<Tuning> = {}): Tuning => ({ ...TUNING, rulesBonus: bonus, sourceBonus: bonus, ...extra });
// A margin below zero is never met, so only the nearest topic is kept.
const ONE_TOPIC = -1;
const VARIANTS: Variant[] = [
  { name: 'no AI (rules only)', scope: 'none', rules: false, source: false, tuning: TUNING },
  { name: 'AI on every post, both 0.03 + hub guard (the old test)', scope: 'all', rules: true, source: true, tuning: withBonus(0.03) },
  { name: 'unsure posts only, both 0.03 + hub guard (what runs now)', scope: 'unsure', rules: true, source: true, tuning: withBonus(0.03) },
  { name: 'unsure posts only, margin 0.02', scope: 'unsure', rules: true, source: true, tuning: withBonus(0.03, { margin: 0.02 }) },
  { name: 'unsure posts only, one topic', scope: 'unsure', rules: true, source: true, tuning: withBonus(0.03, { margin: ONE_TOPIC }) },
  { name: 'unsure posts only, 0.05, margin 0.02', scope: 'unsure', rules: true, source: true, tuning: withBonus(0.05, { margin: 0.02 }) },
  { name: 'only posts with no rule match, margin 0.02', scope: 'label', rules: true, source: true, tuning: withBonus(0.03, { margin: 0.02 }) },
  { name: 'only posts with no rule match, one topic', scope: 'label', rules: true, source: true, tuning: withBonus(0.03, { margin: ONE_TOPIC }) },
];

// Embeds the labelled posts once and scores every variant: how often the main topic is one a person gave (main), and how
// often the topics match exactly (exact). The AI is only asked for the few thousand tokens of the labelled posts.
export async function evaluate(env: AiEnv, labels: Label[], sourceTopics: Map<string, string>) {
  const topics = await loadTopics(env);
  if (!topics?.ready || topics.model !== modelOf(env)) return { error: 'topics are not ready', topics: topics?.examples ?? null };
  const rows = labels.map((l) => {
    const summary = l.summary.length > 200 ? `${l.summary.slice(0, 199).trimEnd()}…` : l.summary;
    const rules = categorize({ tags: [], title: l.title, summary }, sourceTopics.get(l.source));
    return { l, summary, rules };
  });
  const vectors = await embed(env, rows.map((r) => postText({ title: r.l.title, summary: r.summary })));
  const results = VARIANTS.map((v) => {
    let main = 0;
    let exact = 0;
    const misses: { source: string; title: string; expected: string[]; got: string[] }[] = [];
    rows.forEach((r, i) => {
      const prior: Prior = { rules: v.rules && r.rules.by === 'weak' ? r.rules.categories : undefined, source: v.source ? sourceTopics.get(r.l.source) : undefined };
      const got = inScope(v.scope, r.rules.by) ? decide(vectors[i], topics, prior, v.tuning) ?? r.rules.categories : r.rules.categories;
      if (got[0] && r.l.topics.includes(got[0])) main += 1;
      if (got.length === r.l.topics.length && got.every((t) => r.l.topics.includes(t))) exact += 1;
      else misses.push({ source: r.l.source, title: r.l.title, expected: r.l.topics, got });
    });
    return { variant: v.name, main: `${main}/${rows.length}`, mainShare: Number((main / rows.length).toFixed(3)), exactShare: Number((exact / rows.length).toFixed(3)), misses: misses.slice(0, 10) };
  });
  return { posts: rows.length, topicsInUse: topics.examples, results };
}
