export const MAX_FEED_URL_LENGTH = 2048;

// Dot-separated labels of letters, digits and inner hyphens, ending in a letters-only (or punycode) top level: this rules
// out IP addresses (v4 and v6), underscores, and bare names like "intranet".
const DOMAIN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/i;
const BLOCKED_SUFFIXES = ['.local', '.localhost', '.internal', '.lan', '.home', '.home.arpa', '.corp', '.intranet'];

export type FeedUrlCheck = { ok: true; url: string } | { ok: false; error: string };

// The one rule for what a visitor may add as a feed: a plain public https address, with no credentials, custom port,
// IP address or internal-looking name. The page checks it for quick feedback and the Worker checks it again.
// URL does the parsing (it also folds odd IP spellings like 2130706433 into dotted form, and punycodes the host) and
// DOMAIN checks the host.
export function checkFeedUrl(raw: unknown): FeedUrlCheck {
  const fail = (error: string): FeedUrlCheck => ({ ok: false, error });
  if (typeof raw !== 'string' || !raw.trim() || raw.length > MAX_FEED_URL_LENGTH) return fail('Enter a feed address');
  const url = URL.canParse(raw.trim()) ? new URL(raw.trim()) : null;
  if (!url) return fail('That is not a web address');
  if (url.protocol !== 'https:') return fail('Feed addresses must start with https://');
  if (url.username || url.password) return fail('Addresses with a username or password are not allowed');
  if (url.port) return fail('Custom ports are not allowed');
  const host = url.hostname;
  if (!DOMAIN.test(host) || host === 'localhost' || BLOCKED_SUFFIXES.some((s) => host.endsWith(s))) {
    return fail('That address is not allowed');
  }
  url.hash = '';
  return { ok: true, url: url.href };
}
