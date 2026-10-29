-- Saved posts ("read later"). archived_at holds the time a post was saved; archived_item is a small
-- JSON snapshot { source, title, date } so a saved post still shows after it leaves the feed.
-- archived_updated_at decides which save/unsave wins between devices, separately from read state.
ALTER TABLE article_state ADD COLUMN archived_updated_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE article_state ADD COLUMN archived_item TEXT;
