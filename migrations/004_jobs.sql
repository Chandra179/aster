CREATE SCHEMA IF NOT EXISTS jobs;
CREATE TABLE IF NOT EXISTS jobs.feeds (
 source text NOT NULL, board text NOT NULL,
 next_attempt timestamptz NOT NULL, refreshed timestamptz,
 failed boolean NOT NULL DEFAULT false,
 PRIMARY KEY(source,board)
);
CREATE TABLE IF NOT EXISTS jobs.listings (
 id text PRIMARY KEY, source text NOT NULL, board text NOT NULL,
 published timestamptz, expires timestamptz,
 active boolean NOT NULL DEFAULT true, document jsonb NOT NULL,
 changed timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(source,board) REFERENCES jobs.feeds(source,board)
);
CREATE INDEX IF NOT EXISTS jobs_active_by_feed ON jobs.listings(source,board) WHERE active;
CREATE INDEX IF NOT EXISTS jobs_by_date ON jobs.listings(published DESC);

-- Keep compact daily statistics after the source has dropped its listings.
CREATE TABLE IF NOT EXISTS jobs.daily_insights (
 day date PRIMARY KEY,
 all_jobs jsonb NOT NULL, software jsonb,
 row_count bigint NOT NULL, newest_change timestamptz NOT NULL
);

-- Keep lightweight role evidence for two 12-week comparisons.
CREATE TABLE IF NOT EXISTS jobs.role_evidence (
 id text PRIMARY KEY, role text NOT NULL, day date NOT NULL, evidence jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS jobs_role_window ON jobs.role_evidence(role,day);
