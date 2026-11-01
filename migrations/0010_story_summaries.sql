-- One AI summary for a whole News or Environment story (worker/src/story-summary.ts). A story is found by the browser, so the
-- Worker does not know it: the summary remembers which posts it was written from, and a later request for a story that
-- mostly overlaps those posts is given it again instead of making a new one. `links` and `outlets` are JSON arrays.
-- Rows are deleted after three days (the posts they are about are kept four).
CREATE TABLE story_summaries (
  id TEXT PRIMARY KEY,
  bullets TEXT NOT NULL,
  links TEXT NOT NULL,
  outlets TEXT NOT NULL,
  model TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE story_summary_links (
  link TEXT NOT NULL,
  summary_id TEXT NOT NULL,
  PRIMARY KEY (link, summary_id)
);
CREATE INDEX story_summaries_created ON story_summaries (created_at);
