CREATE SCHEMA IF NOT EXISTS news;
CREATE TABLE IF NOT EXISTS news.articles (
  id text PRIMARY KEY,
  published timestamptz NOT NULL,
  item jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS articles_recent ON news.articles (published DESC);
CREATE TABLE IF NOT EXISTS news.feed_state (
  feed text PRIMARY KEY,
  etag text NOT NULL,
  modified text NOT NULL,
  refreshed timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS articles_search ON news.articles USING gin (
 to_tsvector('simple', coalesce(item->>'title','') || ' ' || coalesce(item->>'description','') || ' ' || coalesce(item->>'source','') || ' ' || coalesce(item->>'topics',''))
);
