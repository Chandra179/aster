-- Feeds added by signed-in users. `feeds` is the shared fetch state, one row per URL, so a feed several
-- people follow is fetched once. The posts themselves live in KV (userfeed:<hash of url>).
CREATE TABLE feeds (
  url TEXT PRIMARY KEY,
  title TEXT,
  last_fetched_at INTEGER,
  fail_count INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  item_count INTEGER NOT NULL DEFAULT 0
);

-- Who follows which feed. Private: a feed only ever shows up for the users subscribed to it.
CREATE TABLE subscriptions (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  feed_url TEXT NOT NULL REFERENCES feeds(url) ON DELETE CASCADE,
  label TEXT,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, feed_url)
);
CREATE INDEX subscriptions_feed ON subscriptions (feed_url);
