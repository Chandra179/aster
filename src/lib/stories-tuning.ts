// Runs the story grouping on a saved copy of the news with chosen settings and scores it on the labelled cases, for the /tuning page. The same
// steps as scripts/stories-now.ts --pairs, with no Node-only code, so the page can do them in the browser. Pure.
import { decodeVector, findStories, NEWS_STORIES, type StoryOptions, type StoryResult } from './stories.ts';
import { judgeCase, score, shape, type CaseVerdict, type Score, type Shape, type StoryCase } from './stories-eval.ts';
import type { TrendItem } from './trending.ts';

export type SnapshotItem = TrendItem & { lane?: string };

export interface Snapshot {
  items: SnapshotItem[];
  vectors: Map<string, Int8Array>;
}

// The two files the site serves (/api/news and /api/news-vectors), as text. An error says which file is wrong.
export function parseSnapshot(newsText: string, vectorsText: string): Snapshot {
  let news: { items?: unknown };
  let vec: { vectors?: unknown };
  try {
    news = JSON.parse(newsText);
  } catch {
    throw new Error('The news file is not JSON.');
  }
  try {
    vec = JSON.parse(vectorsText);
  } catch {
    throw new Error('The vectors file is not JSON.');
  }
  if (!Array.isArray(news.items)) throw new Error('The news file has no "items" list. It should be a copy of /api/news.');
  if (!vec.vectors || typeof vec.vectors !== 'object') throw new Error('The vectors file has no "vectors". It should be a copy of /api/news-vectors.');
  const items = (news.items as SnapshotItem[]).filter((i) => i && typeof i.link === 'string' && typeof i.title === 'string' && typeof i.source === 'string' && typeof i.date === 'string');
  const vectors = new Map(Object.entries(vec.vectors as Record<string, unknown>).flatMap(([link, v]) => (typeof v === 'string' ? [[link, decodeVector(v)] as const] : [])));
  return { items, vectors };
}

// The date of the newest post, for taking "now" from a copy that is hours or days old. Null when no post has a date.
export function newestPost(snap: Snapshot): number | null {
  const times = snap.items.map((i) => Date.parse(i.date)).filter(Number.isFinite);
  return times.length ? Math.max(...times) : null;
}

export interface Run {
  verdicts: (CaseVerdict | null)[];
  score: Score;
  shape: Shape;
  // Posts that took part in the grouping at all: in the window, with a vector.
  posts: number;
}

// The grouping of each lane with these settings, as the page does it, and the labelled cases judged on it. A case is judged in the lane its
// posts are in; null when none of its posts are in the copy.
export function runTuning(snap: Snapshot, cases: readonly StoryCase[], tuning: StoryOptions, now: number): Run {
  const laneOf = new Map(snap.items.map((i) => [i.link, i.lane ?? 'news'] as const));
  const lanes = [...new Set(laneOf.values())];
  const results = new Map<string, StoryResult>(lanes.map((l) => [l, findStories(snap.items.filter((i) => laneOf.get(i.link) === l), snap.vectors, now, { ...NEWS_STORIES, ...tuning })] as const));
  const verdicts = cases.map((c) => {
    const lane = c.posts.map((p) => laneOf.get(p.link)).find((l) => l !== undefined);
    return lane === undefined ? null : judgeCase(c, results.get(lane)!);
  });
  const shapes = [...results.values()].map(shape);
  return {
    verdicts,
    score: score(verdicts.filter((v): v is CaseVerdict => v !== null)),
    shape: {
      stories: shapes.reduce((t, s) => t + s.stories, 0),
      posts: shapes.reduce((t, s) => t + s.posts, 0),
      biggestPosts: Math.max(0, ...shapes.map((s) => s.biggestPosts)),
      biggestOutlets: Math.max(0, ...shapes.map((s) => s.biggestOutlets)),
    },
    posts: [...results.values()].reduce((t, r) => t + r.posts.length, 0),
  };
}

export interface Counts {
  // Cases that came out as labelled, of those that could be judged (judgement calls left out).
  right: number;
  judged: number;
  // Cases that must be one story but were not.
  split: number;
  // Cases that must be kept apart but were joined.
  joined: number;
}

export function countsOf(s: Score): Counts {
  return {
    right: s.same.whole + s.diff.apart,
    judged: s.same.total + s.diff.total,
    split: s.same.total - s.same.whole,
    joined: s.diff.total - s.diff.apart,
  };
}

export interface Change {
  name: string;
  same: boolean;
  ambiguous: boolean;
  // null: could not be judged.
  before: boolean | null;
  after: boolean | null;
  verdict: CaseVerdict;
}

// The cases that came out differently under the two runs, in the order of the cases.
export function changedCases(cases: readonly StoryCase[], before: Run, after: Run): Change[] {
  return cases.flatMap((c, i) => {
    const b = before.verdicts[i];
    const a = after.verdicts[i];
    if (!a || (b?.ok ?? null) === (a.ok ?? null)) return [];
    return [{ name: c.name, same: c.same, ambiguous: a.ambiguous, before: b?.ok ?? null, after: a.ok, verdict: a }];
  });
}
