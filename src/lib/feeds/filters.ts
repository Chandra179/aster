import { parentOf } from './categories.ts';

// Chips for topics with fewer posts than this are not shown: a handful of posts is not a filter worth a place in the row.
export const MIN_TOPIC_POSTS = 10;

// The chip for posts no topic fits (a general blog such as Hacker News has many). It is a topic like any other in the filters.
export const OTHER_TOPIC = 'Other';

// The chip for posts that mention a word the visitor follows. Not a topic: it is added to a post's topics only when a word matches.
export const FOLLOW_TOPIC = 'Following';

// A post's topics, or just Other when it has none (an empty name, from a blog with no label, counts as none).
export function topicsOrOther(topics: string[]): string[] {
  return topics.some(Boolean) ? topics : [OTHER_TOPIC];
}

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

// Whether a chip in the topic row is pressed. The first chip has no topic (an empty value) and means "no topic chosen", so it
// is pressed only while none is chosen, and not in the News view, where the topic chips are not in use. Any other chip is
// pressed while its topic is chosen.
export function topicChipPressed(value: string, chosen: ReadonlySet<string>, newsOn: boolean): boolean {
  return value ? chosen.has(value) : !chosen.size && !newsOn;
}

// The source filter after tapping one source in the rail. `all` lists the sources that have posts under the current
// topics. Tapping adds the source, or drops it when it is already chosen; an empty result, or every source chosen,
// means no source filter, which the rail shows as "All". Older links with source=none start with nothing chosen.
export function toggleSource(selected: ReadonlySet<string>, all: readonly string[], name: string, noSources = false): Set<string> {
  const next = new Set(noSources ? [] : selected);
  if (!next.delete(name)) next.add(name);
  return next.size === all.length ? new Set() : next;
}

// Until the personal catalog arrives a URL may refer to an unknown source or topic.
// Validate the current selection when it settles so a later click wins over the URL.
export function knownSelection(names: Iterable<string>, known: ReadonlySet<string>, pending: boolean) {
  return new Set([...names].filter((name) => name && (pending || known.has(name))));
}

// Keep existing comma-separated URLs readable. Use a repeated parameter for
// literal commas and the legacy "none" sentinel in a personal feed's title.
export function writeSourceFilter(params: URLSearchParams, selected: ReadonlySet<string>, none: boolean) {
  if (none) params.set('source', 'none');
  else if ([...selected].some((s) => s.includes(',') || s === 'none')) {
    for (const id of selected) params.append('sourceId', id);
  } else if (selected.size) params.set('source', [...selected].join(','));
}

export function readSourceFilter(params: URLSearchParams) {
  if (params.has('sourceId')) return { none: false, ids: params.getAll('sourceId') };
  const value = params.get('source');
  return { none: value === 'none', ids: value && value !== 'none' ? value.split(',') : [] };
}
