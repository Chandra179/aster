// News Trending, the parts the page and the Worker share: what a news feed and a news post look like, and how the stories
// from src/lib/stories.ts become the cards of the News view. Posts are sorted by section (World, Business, Politics, the regions) by the
// feed they come from, not by the topic rules of the blogs.

import { NEWS_STORIES, NEWS_WINDOW_HOURS, storyTrends } from './stories.ts';
import { ENV_TOPICS } from './environment-topics.ts';
import type { Trend, TrendItem } from './trending.ts';

// One news feed. An outlet may have several (BBC News has World and Business); a story counts the outlet once.
export interface NewsSource {
  name: string;
  outlet: string;
  section: string;
  // 'environment' or 'invention' for those views' feeds; news when absent. Set by the Worker from the list a feed comes from.
  lane?: Lane;
  // 'research' for a journal or an agency: listed in its view, but never counted as an outlet covering a story.
  role?: 'outlet' | 'research';
  // A broad feed (a general science or environment section): its posts show only if they match an Environment topic.
  topicalOnly?: boolean;
  // Where the outlet is based. Stories covered from several countries rank higher.
  country?: string;
  // A square icon (128 px, under /logos/news/icons/) for the chips, story cards and Sources list. Drawn as a one-colour
  // shape like the blog logos, in iconColor ("#rrggbb", or none for the text colour), or as it is when iconOriginal is set.
  icon?: string;
  iconColor?: string;
  iconOriginal?: boolean;
  // Cut the feed to this many characters before parsing, for a feed that is slow to parse; default NEWS_FEED_CHARS in the Worker.
  maxChars?: number;
  // The site refuses the Worker (HTTP 403), so its posts get no Summarise button.
  noSummary?: boolean;
  siteUrl: string;
  feedUrl: string;
}

// A news post as /api/news serves it. `source` is the outlet, so the page and the grouping treat it like any other post.
export interface NewsItem extends TrendItem {
  section: string;
  lane?: Lane;
}

// The views built on the news pipeline (feeds in D1, an embedding per post, stories grouped in the browser).
export type Lane = 'news' | 'environment' | 'invention';
export const LANES: Lane[] = ['news', 'environment', 'invention'];
// Environment is global only: no region or country filters, so it has one section and no chips for it.
// Environment posts are all global; their chips are the topics they are about (environment-topics.ts), not regions.
export const ENV_REGIONS = ['Global'];
export const ENV_SECTIONS = ENV_TOPICS;
// Invention is global too and has no chips under it: the feeds are about one subject already.
export const INVENTION_SECTIONS: string[] = [];
export const sectionsOf = (lane: Lane): string[] => (lane === 'environment' ? ENV_SECTIONS : lane === 'invention' ? INVENTION_SECTIONS : NEWS_SECTIONS);
export const laneOf = (item: { lane?: string }): Lane => (item.lane === 'environment' ? 'environment' : item.lane === 'invention' ? 'invention' : 'news');

export const NEWS_SECTIONS = ['World', 'Business', 'Politics', 'Asia', 'South Asia', 'Africa', 'Europe'];

// A story as the News view shows it.
export interface StoryCard {
  // Tells the card apart from the others: the headline, with " (2)", " (3)" for a later card that has the same headline. The page
  // keys the picked story (and the ?story= link) on this, not on the headline, which two stories can share.
  id: string;
  headline: string;
  // Different outlets, the newest post's first.
  outlets: string[];
  // Newest first.
  links: string[];
  // When the story's oldest and newest posts were published.
  firstAt: number;
  latestAt: number;
  // The section most of its posts are in.
  section: string;
}

// A story whose newest post is this recent is marked new.
export const NEW_WITHIN_MS = 3 * 60 * 60 * 1000;

export function newsTrends(items: NewsItem[], vectors: ReadonlyMap<string, Int8Array>, now: number, countryOf?: (outlet: string) => string): Trend[] {
  return storyTrends(items, vectors, now, countryOf ? { ...NEWS_STORIES, countryOf } : NEWS_STORIES);
}

export function storyCards(trends: Trend[], byLink: ReadonlyMap<string, NewsItem>): StoryCard[] {
  const seen = new Map<string, number>();
  return trends.flatMap((t) => {
    const posts = t.links.flatMap((l) => byLink.get(l) ?? []);
    if (!posts.length) return [];
    const times = posts.map((p) => Date.parse(p.date));
    const bySection = new Map<string, number>();
    for (const p of posts) bySection.set(p.section, (bySection.get(p.section) ?? 0) + 1);
    const nth = (seen.get(t.phrase) ?? 0) + 1;
    seen.set(t.phrase, nth);
    return {
      id: nth === 1 ? t.phrase : `${t.phrase} (${nth})`,
      headline: t.phrase,
      outlets: [...new Set(posts.map((p) => p.source))],
      links: t.links,
      firstAt: Math.min(...times),
      latestAt: Math.max(...times),
      section: [...bySection].sort((a, b) => b[1] - a[1])[0]![0],
    };
  });
}

// A story or post as seen under a section chip: '' is every section. A post may have more than one (`categories`, the
// Environment topics); `section` is its main one.
export const inSection = (item: { section: string; categories?: string[] }, section: string): boolean =>
  !section || item.section === section || !!item.categories?.includes(section);

// "40m ago", "3h ago", "2d ago".
export function ago(now: number, at: number): string {
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  if (minutes < 60) return `${Math.max(minutes, 1)}m ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`;
}

export { NEWS_WINDOW_HOURS };
