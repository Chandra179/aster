-- Remove per-user digest settings now that the digest feed is no longer served.
DROP TABLE IF EXISTS digests;
