import { parentOf } from './categories.ts';

// Chips for topics with fewer posts than this are not shown: a handful of posts is not a filter worth a place in the row.
export const MIN_TOPIC_POSTS = 10;
export const MIN_SUB_POSTS = 5;

// What a blog is, apart from what it writes about. Set per source; a source without one is an engineering blog.
export const KINDS = ['Engineering', 'Research', 'News'];
export const DEFAULT_KIND = 'Engineering';

// The topics that get a chip, in the given order: those with at least `min` posts.
export function visibleTopics(counts: ReadonlyMap<string, number>, order: string[], min = MIN_TOPIC_POSTS): string[] {
  return order.filter((t) => (counts.get(t) ?? 0) >= min);
}

// Whether a post with these topics passes the chosen filters. Nothing chosen passes everything. A chosen topic passes
// its posts; if some of its sub-topics are chosen too, only the posts in one of those pass (picking a sub-topic narrows
// its parent). A sub-topic chosen without its parent does nothing.
export function matchesTopics(postTopics: string[], chosen: ReadonlySet<string>): boolean {
  if (!chosen.size) return true;
  for (const topic of chosen) {
    if (parentOf(topic) || !postTopics.includes(topic)) continue;
    const subs = [...chosen].filter((c) => parentOf(c) === topic);
    if (!subs.length || subs.some((s) => postTopics.includes(s))) return true;
  }
  return false;
}
