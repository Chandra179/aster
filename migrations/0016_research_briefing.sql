-- The weekly research briefing (worker/src/briefing.ts): three themes written by the model from the research posts of one whole
-- week, once per week for everyone. `week_key` is the digest's week key (w-<Monday>). `themes` is a JSON list, or NULL while one
-- reader's request is writing it (that row is the claim that stops a second request from writing it too; a claim older than a few
-- minutes can be taken over). Rows older than about two months are deleted when a new one is written.
CREATE TABLE briefings (
  week_key TEXT PRIMARY KEY,
  themes TEXT,
  model TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- Whether a weekly digest (migration 0015) also carries the briefing.
ALTER TABLE digests ADD COLUMN briefing INTEGER NOT NULL DEFAULT 0;
