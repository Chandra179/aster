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
