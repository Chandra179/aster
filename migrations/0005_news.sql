-- General news for News Trending (worker/src/news.ts). Kept in D1, not KV: a feed is read every few minutes, and KV allows
-- only 1,000 writes a day for the whole site. Posts older than four days are deleted on every run.
CREATE TABLE news_feeds (
  name TEXT PRIMARY KEY,
  checked_at TEXT,
  ok INTEGER NOT NULL DEFAULT 1,
  error TEXT,
  ttl_ms INTEGER,
  retry_at TEXT,
  etag TEXT,
  last_modified TEXT
);

-- One row per post. `outlet` is what the page shows as the source and what a story counts (BBC News, not one of its feeds).
-- `vector` is the embedding as base64, one byte per number, and `model` the model that made it.
CREATE TABLE news_posts (
  link TEXT PRIMARY KEY,
  outlet TEXT NOT NULL,
  section TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  date TEXT NOT NULL,
  vector TEXT,
  model TEXT
);
CREATE INDEX news_posts_date ON news_posts (date);
