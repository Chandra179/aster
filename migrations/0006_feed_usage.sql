-- How many times a signed-in user made the Worker fetch a feed address on a UTC day, to stop one account (or a few) from using
-- up the free plan's 1,000 KV writes a day: every new address is fetched and stored in KV. One row per user, and one row with
-- user_id '*' for the whole site. Same shape as summary_usage (0004).
CREATE TABLE feed_usage (
  day TEXT NOT NULL,
  user_id TEXT NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, user_id)
);
