// What the story code (stories.ts) and the News view (news.ts) pass around: a post, and a group of posts that are one story.

export const DAY = 24 * 60 * 60 * 1000;

export interface TrendItem {
  source: string;
  title: string;
  link: string;
  date: string;
  summary?: string;
}

export interface Trend {
  // The story's name: the headline of its most central post.
  phrase: string;
  // Different outlets that covered it.
  sources: number;
  // Its posts, newest first.
  links: string[];
}
