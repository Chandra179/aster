export const MAX_FEED_URL_LENGTH = 2048;

const BLOCKED_SUFFIXES = ['.local', '.localhost', '.internal', '.lan', '.home', '.home.arpa', '.corp', '.intranet'];

export type FeedUrlCheck = { ok: true; url: string } | { ok: false; error: string };

// The one rule for what a visitor may add as a feed: a plain public https address, with no credentials, custom port,
// IP address or internal-looking name. The page checks it for quick feedback and the Worker checks it again.
export function checkFeedUrl(raw: unknown): FeedUrlCheck {
  const fail = (error: string): FeedUrlCheck => ({ ok: false, error });
  if (typeof raw !== 'string' || !raw.trim() || raw.length > MAX_FEED_URL_LENGTH) return fail('Enter a feed address');
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return fail('That is not a web address');
  }
  if (url.protocol !== 'https:') return fail('Feed addresses must start with https://');
  if (url.username || url.password) return fail('Addresses with a username or password are not allowed');
  if (url.port) return fail('Custom ports are not allowed');
  const host = url.hostname;
  const labels = host.split('.');
  if (
    host.startsWith('[') ||
    labels.length < 2 ||
    /^\d+$/.test(labels[labels.length - 1]) ||
    host === 'localhost' ||
    BLOCKED_SUFFIXES.some((s) => host.endsWith(s))
  ) {
    return fail('That address is not allowed');
  }
  url.hash = '';
  return { ok: true, url: url.href };
}
