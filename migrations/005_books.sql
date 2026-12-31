CREATE SCHEMA IF NOT EXISTS books;
-- Only the official Project Gutenberg catalog is mirrored. The other six
-- catalog APIs are searched on demand and share a bounded in-process cache.
CREATE TABLE IF NOT EXISTS books.catalog (
    id text PRIMARY KEY,
    title text NOT NULL,
    authors text NOT NULL,
    subjects text NOT NULL,
    bookshelves text NOT NULL,
    languages text NOT NULL,
    issued_year integer,
    downloads bigint,
    terms tsvector GENERATED ALWAYS AS (
        to_tsvector('simple', title || ' ' || authors || ' ' || subjects || ' ' || bookshelves)
    ) STORED
);
CREATE INDEX IF NOT EXISTS books_search ON books.catalog USING gin (terms);
CREATE TABLE IF NOT EXISTS books.sync (
    id integer PRIMARY KEY CHECK (id = 1),
    synced_at timestamptz NOT NULL
);
-- Gutendex publishes download counts for Gutenberg IDs. A comparison needs
-- observations for the same title on two consecutive UTC dates.
CREATE TABLE IF NOT EXISTS books.popularity (
    observed date NOT NULL,
    id text NOT NULL,
    downloads bigint NOT NULL CHECK (downloads >= 0),
    PRIMARY KEY (observed, id)
);
