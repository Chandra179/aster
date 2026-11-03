import { categorize, withSubtopics } from './categories.ts';
import type { FeedItem } from './feeds.ts';
import { isHttpUrl } from './url.ts';

// Reddit's public listing (https://www.reddit.com/r/<name>/top.json?t=day&raw_json=1). Unlike its RSS it carries each post's
// score and whether it links out, so a source can keep only link posts above a score. raw_json=1 is needed: without it Reddit
// escapes & < > in titles and addresses (&amp;). Reddit may refuse a Cloudflare IP (403 or 429);
// that shows as a failing source in the Sources list like any other bad feed.
export const isRedditHost = (url: string): boolean => {
  try {
    return /(^|\.)reddit\.com$/.test(new URL(url).hostname);
  } catch {
    return false;
  }
};

export const isRedditListing = (url: string): boolean => {
  try {
    return isRedditHost(url) && new URL(url).pathname.endsWith('.json');
  } catch {
    return false;
  }
};

interface Child {
  data?: {
    title?: unknown;
    url?: unknown;
    permalink?: unknown;
    created_utc?: unknown;
    score?: unknown;
    num_comments?: unknown;
    is_self?: unknown;
    is_video?: unknown;
    is_gallery?: unknown;
    crosspost_parent?: unknown;
    stickied?: unknown;
    over_18?: unknown;
    link_flair_text?: unknown;
  };
}

// Posts that link to something Reddit itself hosts (an image, a video, a gallery, another Reddit page) have no article to read.
const REDDIT_HOSTS = /(^|\.)(reddit\.com|redd\.it|redditmedia\.com|redditstatic\.com)$/;
const hostedByReddit = (url: string): boolean => {
  try {
    return REDDIT_HOSTS.test(new URL(url).hostname);
  } catch {
    return true;
  }
};

// Link posts only (a text post is a question or a rant, and has no article to read; an image or video hosted by Reddit has
// none either), no pinned or adult posts, and a score of at least minScore. The post's link is the article; the summary
// holds the score and the address of the discussion.
export function parseRedditListing(json: unknown, source: string, minScore: number, fallbackCategory?: string): FeedItem[] {
  const children = (json as { data?: { children?: Child[] } } | null)?.data?.children;
  if (!Array.isArray(children)) throw new Error('Not a Reddit listing');
  const items: FeedItem[] = [];
  for (const { data: d } of children) {
    if (!d || typeof d.title !== 'string' || typeof d.url !== 'string' || typeof d.created_utc !== 'number') continue;
    if (d.is_self || d.is_video || d.is_gallery || d.crosspost_parent || d.stickied || d.over_18) continue;
    if (typeof d.score !== 'number' || d.score < minScore) continue;
    if (!isHttpUrl(d.url) || hostedByReddit(d.url)) continue;
    const flair = typeof d.link_flair_text === 'string' ? d.link_flair_text : '';
    const comments = typeof d.num_comments === 'number' ? d.num_comments : 0;
    const thread = typeof d.permalink === 'string' && d.permalink.startsWith('/r/') ? ` · reddit.com${d.permalink}` : '';
    const summary = `${d.score} points, ${comments} comments${flair ? ` · ${flair}` : ''}${thread}`;
    const post = { tags: flair ? [flair] : [], title: d.title, summary: '' };
    const { categories: topics, by } = categorize(post, fallbackCategory);
    const categories = withSubtopics(topics, post);
    items.push({ source, title: d.title, link: d.url, date: new Date(d.created_utc * 1000), summary, ...(categories.length && { categories }), by });
  }
  return items.sort((a, b) => b.date.valueOf() - a.date.valueOf());
}
