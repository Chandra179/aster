// The VPS locks each group while its job runs, so a slow refresh cannot overlap
// the next one. The Worker also accepts manual local ingest via Wrangler.
export function vpsTriggers(minute: number) {
  const triggers = ['news-discovery', 'cards'];
  if (minute % 5 === 0 || minute % 5 === 2) triggers.push('feeds');
  return triggers;
}

export function scheduledJob(trigger: string, scheduledTime: number) {
  const minute = new Date(scheduledTime).getUTCMinutes();
  switch (trigger) {
    case 'feeds':
      return minute % 5 === 2 ? 'user' : 'curated';
    case 'cards':
      return 'cards';
    case 'news-discovery':
      return minute % 2 === 0 ? 'news' : 'discovery';
    default:
      return 'curated';
  }
}
