-- The News section "Business" is now "Economy". INSERT OR IGNORE keeps stored rows as they were, so rename them here.
UPDATE news_posts SET section = 'Economy' WHERE section = 'Business';
