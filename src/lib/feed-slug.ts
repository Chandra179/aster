import { OTHER_TOPIC } from './filters.ts';

// The part of a feed address that names a topic or a blog: lower case, letters and digits, other runs turned into one dash.
// "AI and ML" is ai-and-ml, "Web and Mobile" is web-and-mobile, "Hugging Face" is hugging-face.
export const feedSlug = (name: string): string =>
  name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

export const TOPIC_FEED_PREFIX = '/reads/topic/';
export const BLOG_FEED_PREFIX = '/reads/blog/';

// The address of the RSS feed for one topic (the Other topic included) or one blog.
export const topicFeedPath = (topic: string): string => `${TOPIC_FEED_PREFIX}${feedSlug(topic || OTHER_TOPIC)}.xml`;
export const blogFeedPath = (source: string): string => `${BLOG_FEED_PREFIX}${feedSlug(source)}.xml`;
