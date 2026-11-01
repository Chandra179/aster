-- Removes every stored summary. Until commit ce33361 the model was shown the page text and the title and description that
-- the reader's own request carried, so a reader could have steered the summary every later reader was served. From then on
-- it is shown the post as the aggregator stored it. A summary made before that cannot be told apart from a good one, so all
-- of them go; each is made again the next time someone asks, within the daily limits.
--
-- Costs: a post that has since dropped out of the list cannot be summarised again (the endpoint only summarises posts the
-- aggregator holds), so its summary is gone for good. Daily counts in summary_usage are untouched.
DELETE FROM summaries;
