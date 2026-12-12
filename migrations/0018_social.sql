CREATE TABLE IF NOT EXISTS social_posts (
  link TEXT PRIMARY KEY, topic TEXT NOT NULL, at INTEGER NOT NULL, did TEXT NOT NULL,
  fingerprint TEXT NOT NULL, destination TEXT, item TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS social_topic ON social_posts(topic, at);
CREATE INDEX IF NOT EXISTS social_date ON social_posts(at);
CREATE TABLE IF NOT EXISTS social_topics (
  id TEXT PRIMARY KEY, seed TEXT NOT NULL, headline TEXT NOT NULL, regions TEXT NOT NULL, words TEXT NOT NULL,
  vector TEXT, latest INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS social_samples (
  seed TEXT NOT NULL, at INTEGER NOT NULL, complete INTEGER NOT NULL, PRIMARY KEY(seed,at)
);
CREATE INDEX IF NOT EXISTS social_latest ON social_topics(latest);
CREATE INDEX IF NOT EXISTS social_seed ON social_topics(seed, latest);
CREATE INDEX IF NOT EXISTS social_destination ON social_posts(destination, at);
CREATE INDEX IF NOT EXISTS social_sample_date ON social_samples(at);
