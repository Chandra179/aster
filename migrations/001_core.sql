CREATE SCHEMA IF NOT EXISTS identity;
CREATE SCHEMA IF NOT EXISTS library;
CREATE TABLE IF NOT EXISTS identity.users (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    subject text NOT NULL UNIQUE,
    name text NOT NULL
);
CREATE TABLE IF NOT EXISTS identity.sessions (
    token_hash bytea PRIMARY KEY,
    user_id bigint NOT NULL REFERENCES identity.users ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS session_expiry ON identity.sessions(expires_at);
CREATE TABLE IF NOT EXISTS library.readers (
    user_id bigint PRIMARY KEY REFERENCES identity.users ON DELETE CASCADE,
    revision bigint NOT NULL DEFAULT 1,
    state jsonb NOT NULL
);
