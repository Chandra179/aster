// A source that fetched fine, or failed for good (404, 406, bad body), is cached for 6 hours; one that failed for a
// transient reason is tried again after an hour. Every retry costs KV writes, and the free plan allows 1,000 a day.
export const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
export const RETRY_AFTER_MS = 60 * 60 * 1000;
// A source is read again after about a quarter of its usual gap between posts, kept between these limits, so a blog
// that posts once a month is not read as often as one that posts every day. Needs MIN_POSTS_FOR_TTL different dates to judge.
export const MIN_TTL_MS = 2 * 60 * 60 * 1000;
export const MAX_TTL_MS = 24 * 60 * 60 * 1000;
const MIN_POSTS_FOR_TTL = 5;
const GAP_SAMPLE = 10;

export const CRASH_ERROR = 'Could not be read in time. The feed may be too large.';

// How long to trust a good read of a source. Posts are newest first. When this read brought new posts the wait is never
// longer than the default, so a blog that wakes up after a quiet spell is not left waiting for a day.
// News reads much more often than blogs, so it passes its own limits (worker/src/news/news.ts).
export interface TtlBounds {
  min: number;
  max: number;
  // The wait when there are too few dated posts to judge, and the longest wait after a read that found new posts.
  fallback: number;
}
const BLOG_TTL: TtlBounds = { min: MIN_TTL_MS, max: MAX_TTL_MS, fallback: CACHE_TTL_MS };

export function refreshAfterMs(items: { date: string }[], foundNew: boolean, bounds: TtlBounds = BLOG_TTL): number {
  // Posts listed at one moment count once: a feed that dates a whole day's batch alike (arXiv) would otherwise show a gap
  // of zero and be read as often as possible, when it changes once a day.
  const times = [...new Set(items.map((i) => Date.parse(i.date)).filter((t) => !Number.isNaN(t)))].slice(0, GAP_SAMPLE);
  if (times.length < MIN_POSTS_FOR_TTL) return bounds.fallback;
  const gaps = times.slice(0, -1).map((t, i) => t - times[i + 1]).sort((a, b) => a - b);
  const median = gaps[Math.floor(gaps.length / 2)];
  const ttl = Math.min(bounds.max, Math.max(bounds.min, median / 4));
  return foundNew ? Math.min(ttl, bounds.fallback) : ttl;
}
