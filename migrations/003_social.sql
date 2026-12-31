CREATE SCHEMA IF NOT EXISTS social;
CREATE TABLE IF NOT EXISTS social.posts (
  id text PRIMARY KEY,
  published timestamptz NOT NULL,
  item jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS social_recent ON social.posts (published DESC);
CREATE INDEX IF NOT EXISTS posts_search ON social.posts USING gin (
 to_tsvector('simple', coalesce(item->>'title','') || ' ' || coalesce(item->>'description',''))
);
CREATE INDEX IF NOT EXISTS social_destination ON social.posts ((item->'details'->>'destination'),published DESC);
CREATE TABLE IF NOT EXISTS social.samples (
  topic text NOT NULL,
  sampled timestamptz NOT NULL,
  complete boolean NOT NULL,
  PRIMARY KEY(topic,sampled)
);
