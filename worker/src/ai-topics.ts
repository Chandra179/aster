// The maths behind the AI stage: topic "centres" built from example posts, and the nearest-centre decision.
// Pure functions only (no AI calls, no KV), so they are easy to test.

export interface Topics {
  model: string;
  builtAt: string;
  // false when the examples were too few or too inconsistent to trust; the AI stage then stays off.
  ready: boolean;
  error?: string;
  // Unit-length centre vector per topic.
  centres: Record<string, number[]>;
  examples: Record<string, number>;
  // Share of examples whose nearest other-centre test (leave one out) picked their own topic.
  agreement: number;
  // A post below this similarity to every centre is left with its blog's label.
  minSim: number;
}

export const MIN_EXAMPLES = 8;
export const MAX_EXAMPLES_PER_TOPIC = 40;
export const MAX_EXAMPLES_PER_SOURCE = 8;
export const MIN_AGREEMENT = 0.6;
// A second topic is added when it is this close to the first (cosine similarity).
export const MARGIN = 0.04;
// minSim is this share of the examples' own similarity that must pass (the lowest 5% are allowed to fall below).
const KEEP_SHARE = 0.95;

export const dot = (a: number[], b: number[]) => a.reduce((sum, x, i) => sum + x * b[i], 0);
const unit = (v: number[]) => {
  const n = Math.sqrt(dot(v, v)) || 1;
  return v.map((x) => x / n);
};
const sum = (vs: number[][]) => vs.reduce((acc, v) => acc.map((x, i) => x + v[i]), new Array<number>(vs[0].length).fill(0));

// Builds the centres from example vectors per topic. Topics with fewer than MIN_EXAMPLES are left out.
export function buildTopics(examples: Record<string, number[][]>, model: string, now: Date): Topics {
  const usable = Object.entries(examples).filter(([, vs]) => vs.length >= MIN_EXAMPLES);
  const unitVectors = new Map(usable.map(([topic, vs]) => [topic, vs.map(unit)]));
  const sums = new Map(usable.map(([topic]) => [topic, sum(unitVectors.get(topic)!)]));
  const centres: Record<string, number[]> = {};
  for (const [topic] of usable) centres[topic] = unit(sums.get(topic)!);

  // Leave one out: each example is judged against centres that do not include itself.
  let right = 0;
  let total = 0;
  const own: number[] = [];
  for (const [topic] of usable) {
    for (const v of unitVectors.get(topic)!) {
      const ownCentre = unit(sums.get(topic)!.map((x, i) => x - v[i]));
      const ownSim = dot(v, ownCentre);
      own.push(ownSim);
      const best = usable.every(([other]) => other === topic || dot(v, centres[other]) < ownSim);
      total += 1;
      if (best) right += 1;
    }
  }
  own.sort((a, b) => a - b);
  const agreement = total ? right / total : 0;
  const ready = usable.length >= 2 && agreement >= MIN_AGREEMENT;
  return {
    model,
    builtAt: now.toISOString(),
    ready,
    centres,
    examples: Object.fromEntries(usable.map(([topic, vs]) => [topic, vs.length])),
    agreement,
    minSim: own.length ? own[Math.floor(own.length * (1 - KEEP_SHARE))] : 1,
    ...(ready ? {} : { error: usable.length < 2 ? 'too few examples' : `agreement ${agreement.toFixed(2)} is below ${MIN_AGREEMENT}` }),
  };
}

// The post's topics from its embedding: the nearest centre, plus the second when it is just as close.
// null when the post is too far from every centre, so the caller keeps the blog's label.
export function decide(vector: number[], topics: Topics): string[] | null {
  const v = unit(vector);
  const sims = Object.entries(topics.centres)
    .map(([topic, centre]) => ({ topic, sim: dot(v, centre) }))
    .sort((a, b) => b.sim - a.sim);
  if (!sims.length || sims[0].sim < topics.minSim) return null;
  const picked = [sims[0].topic];
  if (sims[1] && sims[1].sim >= topics.minSim && sims[0].sim - sims[1].sim <= MARGIN) picked.push(sims[1].topic);
  return picked;
}
