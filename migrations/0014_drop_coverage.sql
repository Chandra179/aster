-- The "What should I read next?" feature was removed; drop its tables (added in 0013).
DROP INDEX IF EXISTS coverage_analysis_expiry;
DROP TABLE IF EXISTS coverage_analysis;
DROP TABLE IF EXISTS coverage_usage;
