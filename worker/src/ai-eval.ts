import { categorize } from '../../src/lib/categories.ts';
import { decide, TUNING, type Prior, type Tuning } from './ai-topics.ts';
import { embed, loadTopics, modelOf, postText, type AiEnv } from './ai-classify.ts';

// A hand-labelled post (worker/eval/labels.json): the topics a person would give it, main one first.
export interface Label {
  source: string;
  title: string;
  summary: string;
  topics: string[];
}

interface Variant {
  name: string;
  rules: boolean;
  source: boolean;
  tuning: Tuning;
}

const withBonus = (bonus: number, extra: Partial<Tuning> = {}): Tuning => ({ ...TUNING, rulesBonus: bonus, sourceBonus: bonus, ...extra });
const VARIANTS: Variant[] = [
  { name: 'no AI (rules only)', rules: false, source: false, tuning: TUNING },
  { name: 'AI, no prior (before)', rules: false, source: false, tuning: withBonus(0, { hub: null }) },
  { name: 'AI + rules prior 0.03', rules: true, source: false, tuning: withBonus(0.03, { hub: null }) },
  { name: 'AI + blog topic 0.03', rules: false, source: true, tuning: withBonus(0.03, { hub: null }) },
  { name: 'AI + both 0.02', rules: true, source: true, tuning: withBonus(0.02, { hub: null }) },
  { name: 'AI + both 0.03', rules: true, source: true, tuning: withBonus(0.03, { hub: null }) },
  { name: 'AI + both 0.05', rules: true, source: true, tuning: withBonus(0.05, { hub: null }) },
  { name: 'AI + both 0.03 + hub guard', rules: true, source: true, tuning: withBonus(0.03) },
  { name: 'AI + both 0.05 + hub guard', rules: true, source: true, tuning: withBonus(0.05) },
  { name: 'AI + both 0.03 + hub guard, margin 0.02', rules: true, source: true, tuning: withBonus(0.03, { margin: 0.02 }) },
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
      const got = v.name.startsWith('no AI') ? r.rules.categories : decide(vectors[i], topics, prior, v.tuning) ?? r.rules.categories;
      if (got[0] && r.l.topics.includes(got[0])) main += 1;
      if (got.length === r.l.topics.length && got.every((t) => r.l.topics.includes(t))) exact += 1;
      else misses.push({ source: r.l.source, title: r.l.title, expected: r.l.topics, got });
    });
    return { variant: v.name, main: `${main}/${rows.length}`, mainShare: Number((main / rows.length).toFixed(3)), exactShare: Number((exact / rows.length).toFixed(3)), misses: misses.slice(0, 12) };
  });
  return { posts: rows.length, topicsInUse: topics.examples, results };
}
