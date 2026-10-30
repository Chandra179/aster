-- AI summaries of posts (3 bullets, JSON array of strings). One row per post link, so a post is summarised once
-- and every later request is a plain read.
CREATE TABLE summaries (
  link TEXT PRIMARY KEY,
  bullets TEXT NOT NULL,
  model TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- How many summaries were made on a UTC day: one row per user, and one row with user_id '*' for the whole site.
CREATE TABLE summary_usage (
  day TEXT NOT NULL,
  user_id TEXT NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, user_id)
);
