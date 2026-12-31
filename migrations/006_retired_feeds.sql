-- Both RSS endpoints now redirect to a sign-up form. Keep historical listings.
DELETE FROM jobs.feeds f
WHERE source IN ('germantechjobs','swissdevjobs')
  AND refreshed IS NULL
  AND NOT EXISTS (SELECT FROM jobs.listings l WHERE l.source=f.source AND l.board=f.board);
