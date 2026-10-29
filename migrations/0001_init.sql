-- Accounts: one row per Google user. Only the stable Google id (sub), name and picture are kept.
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  google_sub TEXT NOT NULL UNIQUE,
  name TEXT,
  picture TEXT,
  created_at INTEGER NOT NULL
);

-- Server-side sessions. Only the SHA-256 of the cookie token is stored, so a leaked database
-- cannot be used to sign in.
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_expires ON sessions (expires_at);

-- One row per user and post (keyed by the post link). read_at is NULL while unread. archived_at is
-- reserved for the archive feature. updated_at (ms) decides which write wins between devices.
CREATE TABLE article_state (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  article_link TEXT NOT NULL,
  read_at INTEGER,
  archived_at INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, article_link)
);
CREATE INDEX article_state_user_updated ON article_state (user_id, updated_at);
