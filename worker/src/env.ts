export interface Env {
  FEEDS: KVNamespace;
  ASSETS: Fetcher;
  SITE_URL: string;
  // Sign-in is optional: it stays off until these are configured.
  DB?: D1Database;
  BLUESKY_LIMIT?: RateLimit;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  // Optional AI stage for posts the word rules cannot place: the Workers AI binding, and "on" to enable it.
  AI?: Ai;
  AI_CLASSIFY?: string;
  NEWS_ENABLED?: boolean;
  AI_MODEL?: string;
  // "on" only while measuring topic quality: opens /api/ai-eval (see ai/ai-eval.ts).
  AI_EVAL?: string;
  // "on" opens POST /api/summary (see summaries/summary.ts); the model and the daily limits are optional.
  SUMMARY?: string;
  SUMMARY_MODEL?: string;
  SUMMARY_PER_USER_DAY?: string;
  SUMMARY_SITE_DAY?: string;
}
