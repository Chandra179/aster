-- Limits for the embedding job of News (worker/src/embed-plan.ts).
--
-- ai_usage: the estimated tokens sent to the model on a UTC day, one row per job, so the job stops at its ceiling instead of
-- using up the free 10,000 neurons a day that the topic stage and the summaries share.
CREATE TABLE ai_usage (
  day TEXT NOT NULL,
  kind TEXT NOT NULL,
  tokens INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, kind)
);

-- When the model last failed to embed this post. A post with a mark is left out of the batches for a while and then tried on
-- its own, so one post the model cannot take does not hold up all the others. Cleared when the post gets its vector.
ALTER TABLE news_posts ADD COLUMN embed_failed_at TEXT;
