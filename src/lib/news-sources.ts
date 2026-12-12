import news from '../data/news-sources.json';
import environment from '../data/environment-sources.json';
import invention from '../data/invention-sources.json';
import type { Lane, NewsSource } from './news.ts';

type FeedConfig = Omit<NewsSource, 'role'> & { role?: string; trust?: string };

function withLane(feeds: FeedConfig[], lane: Lane) {
  return feeds.map((feed) => ({
    ...feed,
    lane,
    role: feed.role === 'research' || feed.role === 'outlet' ? feed.role : undefined,
  } satisfies NewsSource));
}

export const newsSources = [
  ...withLane(news, 'news'),
  ...withLane(environment, 'environment'),
  ...withLane(invention, 'invention'),
];

export interface NewsOutlet {
  outlet: string;
  lane: Lane;
  research: boolean;
  topicalOnly: boolean;
  country: string;
  icon: string;
  iconColor: string;
  iconOriginal: boolean;
  feeds: string[];
}

// The Sources sheet lists an outlet once per lane, even when it supplies several feeds.
export function newsOutlets(): NewsOutlet[] {
  const outlets = new Map<string, NewsOutlet>();
  for (const feed of newsSources) {
    const key = `${feed.lane}:${feed.outlet}`;
    const outlet = outlets.get(key);
    if (outlet) {
      outlet.feeds.push(feed.name);
      continue;
    }
    outlets.set(key, {
      outlet: feed.outlet,
      lane: feed.lane,
      research: feed.role === 'research',
      topicalOnly: feed.topicalOnly ?? false,
      country: feed.country ?? '',
      icon: feed.icon ?? '',
      iconColor: feed.iconColor ?? '',
      iconOriginal: feed.iconOriginal ?? false,
      feeds: [feed.name],
    });
  }
  return [...outlets.values()];
}
