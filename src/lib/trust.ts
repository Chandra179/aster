// Optional source disclosures shown as small labels on posts. A source without a configured tier gets no label;
// that alone says nothing about its editorial or peer-review process.
export const TRUST_TIERS = {
  state: { label: 'State media', help: 'Run or funded by a government, so it may carry an official line.' },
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

const rank = (map: TrustMap, source: string) => (Object.hasOwn(map, source) ? 1 : 0);

// The same article under several sources is listed once, under the source that
// is the most trusted; a tie keeps the first. The order of the rest is unchanged.
export function dedupeByLink<T extends { link: string; source: string }>(items: T[], map: TrustMap): T[] {
  const best = new Map<string, T>();
  for (const item of items) {
    const kept = best.get(item.link);
    if (!kept || rank(map, item.source) < rank(map, kept.source)) best.set(item.link, item);
  }
  return items.filter((item) => best.get(item.link) === item);
}
