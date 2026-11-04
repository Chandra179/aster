-- The digest (worker/src/digest.ts): one RSS feed per signed-in reader at a private address, /digest/<token>.xml.
-- The token is the address, so anyone holding it can read the digest; resetting it from the digest page makes a new one and the
-- old address stops working. The followed words come from muted_sources (`follow:<word>` rows), so they are not copied here.
CREATE TABLE digests (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE,
  cadence TEXT NOT NULL DEFAULT 'daily',
  words INTEGER NOT NULL DEFAULT 1,
  news INTEGER NOT NULL DEFAULT 1,
  environment INTEGER NOT NULL DEFAULT 0,
  invention INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
