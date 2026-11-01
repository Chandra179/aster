// The text of a failed feed read that may be shown to anyone: /reads.json and /api/news list it next to each source, and the
// page prints it ("Unavailable: ..."). The messages this code writes itself are kept; anything else (the text of a network or
// TLS exception, which can name hosts, addresses or runtime internals) is replaced by a general line. The full text stays in
// the stored state and in Workers Logs.
const KNOWN = [
  /^HTTP \d{3}$/,
  /^Feed is larger than \d+ KB and has no complete post to keep$/,
  /^Unrecognized feed format \(expected RSS 2\.0 or Atom\)$/,
  /^Could not be read in time\. The feed may be too large\.$/,
  /^No feed URL configured$/,
  /^Not fetched yet$/,
];
const TIMED_OUT = /time ?out|timed out|aborted/i;
export const GENERAL_ERROR = 'Could not be fetched';

export function publicError(raw: string | null | undefined): string | null {
  if (!raw) return null;
  if (KNOWN.some((k) => k.test(raw))) return raw;
  return TIMED_OUT.test(raw) ? 'The site did not answer in time' : GENERAL_ERROR;
}
