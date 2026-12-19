// The shared trigger interleaves curated refreshes at :00, :05, … with user refreshes at :02, :07, …
// Each invocation still refreshes one kind of feed so each job gets its own CPU budget.
export const FEED_REFRESH_CRON = '0,2,5,7,10,12,15,17,20,22,25,27,30,32,35,37,40,42,45,47,50,52,55,57 * * * *';
// Both run every minute. Cloudflare passes the exact configured expression to scheduled().
export const CARD_CRON = '* * * * *';
export const NEWS_DISCOVERY_CRON = '0-59 * * * *';

export function scheduledJob(cron: string, scheduledTime: number) {
  const minute = new Date(scheduledTime).getUTCMinutes();
  switch (cron) {
    case FEED_REFRESH_CRON:
      return minute % 5 === 2 ? 'user' : 'curated';
    case CARD_CRON:
      return 'cards';
    case NEWS_DISCOVERY_CRON:
      return minute % 2 === 0 ? 'news' : 'discovery';
    // Previous schedules may fire while trigger changes propagate.
    case '*/2 * * * *':
      return 'news';
    case '1-59/2 * * * *':
      return 'discovery';
    case '2-59/5 * * * *':
      return 'user';
    default:
      // Includes the local ingest command and the original curated feed schedule.
      return 'curated';
  }
}
