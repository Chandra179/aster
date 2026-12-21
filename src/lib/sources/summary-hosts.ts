// Which links the Summarise button may fetch (worker/src/summaries/summary.ts), shared so the page can hide the button where it would be refused.

// Only the sites this aggregator reads (and their subdomains) may be fetched, so the endpoint cannot be used to
// load an arbitrary address.
// A source with noSummary set (a site that answers the Worker with 403) adds nothing, so its posts get no button.
export function allowedHosts(sources: { siteUrl: string; feedUrl: string; noSummary?: boolean }[]): string[] {
  const hosts = new Set<string>();
  for (const s of sources) {
    if (s.noSummary) continue;
    for (const url of [s.siteUrl, s.feedUrl]) {
      try {
        hosts.add(new URL(url).hostname.toLowerCase());
      } catch {
        // A bad address in the list simply allows nothing.
      }
    }
  }
  return [...hosts];
}

export function hostAllowed(link: string, hosts: string[]): boolean {
  try {
    const url = new URL(link);
    if (url.protocol !== 'https:' || url.username || url.password) return false;
    const host = url.hostname.toLowerCase();
    return hosts.some((h) => host === h || host.endsWith(`.${h}`));
  } catch {
    return false;
  }
}
