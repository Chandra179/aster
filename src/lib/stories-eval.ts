// Scores the grouping of stories.ts against hand-labelled cases (worker/eval/news-stories.json), for tuning Z_LINK, NEIGHBOURS
// and Z_AVG with scripts/stories-now.ts. The z of a pair says how alike two posts are; what matters is whether they end up in
// the same story once the other settings (the closest-posts rule, the trimming) have had their say, so this looks at stories.
import type { StoryResult } from './stories.ts';

export interface StoryCase {
  name: string;
  // true: these posts must be one story. false: they must not be.
  same: boolean;
  // A call that could go either way: it is reported, but left out of the score.
  ambiguous?: boolean;
  posts: { source: string; title: string; link: string }[];
}

export interface CaseVerdict {
  name: string;
  same: boolean;
  ambiguous: boolean;
  // How many of the case's posts took part in the grouping (in the window, with a vector, in this lane).
  found: number;
  // The most of them that ended up in one story.
  together: number;
  // The sources of the posts that are not in that story, and whether each is in another story or in none.
  apart: { source: string; story: boolean }[];
  // Came out as labelled. null when fewer than two posts could be judged.
  ok: boolean | null;
}

export function judgeCase(c: StoryCase, result: StoryResult): CaseVerdict {
  const at = new Map(result.posts.map((p, i) => [p.link, i] as const));
  const storyOf = new Map<number, number>();
  result.stories.forEach((s, k) => s.members.forEach((m) => storyOf.set(m, k)));
  const present = c.posts.filter((p) => at.has(p.link)).map((p) => ({ source: p.source, story: storyOf.get(at.get(p.link)!) }));
  const counts = new Map<number, number>();
  for (const p of present) if (p.story !== undefined) counts.set(p.story, (counts.get(p.story) ?? 0) + 1);
  let main: number | undefined;
  let together = 0;
  for (const [story, count] of counts) {
    if (count > together) {
      main = story;
      together = count;
    }
  }
  const found = present.length;
  return {
    name: c.name,
    same: c.same,
    ambiguous: c.ambiguous === true,
    found,
    together,
    apart: present.filter((p) => p.story !== main || main === undefined).map((p) => ({ source: p.source, story: p.story !== undefined })),
    // Posts that must be one story all share one; posts that must not be have no story with two of them.
    ok: found < 2 ? null : c.same ? together === found : together < 2,
  };
}

export interface Score {
  // Cases that must be one story: how many came out whole, how many could be judged, and the average share of a case's posts
  // that sat together (a case split 4 + 1 is closer than one split 3 + 2).
  same: { whole: number; total: number; share: number };
  // Cases that must not be one story: how many were kept apart.
  diff: { apart: number; total: number };
  // Judgement calls, kept out of the numbers above: how many came out as labelled, of how many judged.
  ambiguous: { asLabelled: number; total: number };
}

export function score(verdicts: CaseVerdict[]): Score {
  const judged = verdicts.filter((v) => v.ok !== null);
  const sure = judged.filter((v) => !v.ambiguous);
  const same = sure.filter((v) => v.same);
  const diff = sure.filter((v) => !v.same);
  const unsure = judged.filter((v) => v.ambiguous);
  return {
    same: { whole: same.filter((v) => v.ok).length, total: same.length, share: same.length ? same.reduce((t, v) => t + v.together / v.found, 0) / same.length : 0 },
    diff: { apart: diff.filter((v) => v.ok).length, total: diff.length },
    ambiguous: { asLabelled: unsure.filter((v) => v.ok).length, total: unsure.length },
  };
}

export interface Shape {
  stories: number;
  // Posts that are in some story, and the most posts / outlets in one story. A setting that gathers everything into a few
  // huge stories shows here even when every labelled case passes.
  posts: number;
  biggestPosts: number;
  biggestOutlets: number;
}

export function shape(result: StoryResult): Shape {
  const outlets = (members: number[]) => new Set(members.map((m) => result.posts[m]!.source)).size;
  return {
    stories: result.stories.length,
    posts: result.stories.reduce((t, s) => t + s.members.length, 0),
    biggestPosts: Math.max(0, ...result.stories.map((s) => s.members.length)),
    biggestOutlets: Math.max(0, ...result.stories.map((s) => outlets(s.members))),
  };
}
