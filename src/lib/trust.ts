// How far a source can be taken at its word, shown as a small label on its posts. A source with no tier is an edited outlet
// (a newsroom or a company's own blog) and gets no label. Nothing is hidden or reordered by it: it only tells the reader.
export const TRUST_TIERS = {
  state: { label: 'State media', help: 'Run or funded by a government, so it may carry an official line.' },
  community: { label: 'Community', help: 'Posted or voted on by users, or not peer reviewed. Nobody edited it.' },
  promotional: { label: 'Promotional', help: 'Often rewrites press releases or argues a cause; check the claim at its source.' },
} as const;

export type Trust = keyof typeof TRUST_TIERS;

export const trustOf = (value: unknown): Trust | undefined =>
  typeof value === 'string' && Object.hasOwn(TRUST_TIERS, value) ? (value as Trust) : undefined;

export type TrustMap = Record<string, Trust>;

// Which sources carry a tier, by feed name and by outlet name so a News post finds it either way.
export function buildTrustMap(sources: { name: string; outlet?: string; trust?: string }[]): TrustMap {
  const map: TrustMap = {};
  for (const s of sources) {
    const t = trustOf(s.trust);
    if (t) for (const key of [s.name, s.outlet]) if (key) map[key] = t;
  }
  return map;
}

// The tier to show on a post, or undefined: a personal feed is never labelled, even when its name matches a curated source.
export const tierOfPost = (map: TrustMap, source: string, personal: ReadonlySet<string> | readonly string[]): Trust | undefined =>
  (Array.isArray(personal) ? personal.includes(source) : (personal as ReadonlySet<string>).has(source)) ? undefined : Object.hasOwn(map, source) ? map[source] : undefined;

// A story with no edited outlet among its sources says so: for a state-media-only story that is the whole point of the label.
export function storyTrustNote(outlets: string[], map: TrustMap): string {
  if (!outlets.length) return '';
  const tiers = outlets.map((o) => (Object.hasOwn(map, o) ? map[o] : undefined));
  if (tiers.some((t) => !t)) return '';
  return `No edited outlet: ${[...new Set(tiers as Trust[])].map((t) => TRUST_TIERS[t].label.toLowerCase()).join(', ')} only`;
}

const RANK: Record<Trust, number> = { promotional: 1, state: 1, community: 2 };
const rank = (map: TrustMap, source: string) => (Object.hasOwn(map, source) ? RANK[map[source]] : 0);

// The same article under several sources (two subreddits, or Hacker News and a blog) is listed once, under the source that
// is the most trusted; a tie keeps the first. The order of the rest is unchanged.
export function dedupeByLink<T extends { link: string; source: string }>(items: T[], map: TrustMap): T[] {
  const best = new Map<string, T>();
  for (const item of items) {
    const kept = best.get(item.link);
    if (!kept || rank(map, item.source) < rank(map, kept.source)) best.set(item.link, item);
  }
  return items.filter((item) => best.get(item.link) === item);
}
