-- Content-addressed snapshots: changes to text, membership, reference, model, or prompt invalidate the result.
-- A short pending lease prevents concurrent readers from paying for the same analysis twice.
CREATE TABLE IF NOT EXISTS coverage_analysis (
  id TEXT PRIMARY KEY,
  result TEXT,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS coverage_analysis_expiry ON coverage_analysis(expires_at);

-- Coverage also consumes summary_usage; this extra site counter limits its share of that existing allowance.
CREATE TABLE IF NOT EXISTS coverage_usage (
  day TEXT NOT NULL,
  user_id TEXT NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, user_id)
);
