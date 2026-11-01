-- The Environment view runs on the News pipeline (worker/src/news.ts): its feeds and posts share these tables, told apart by
-- `lane` ('news' or 'environment'). Rows that exist already are news.
ALTER TABLE news_posts ADD COLUMN lane TEXT NOT NULL DEFAULT 'news';
