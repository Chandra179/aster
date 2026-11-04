import { newestOutlets, pickOutlets, type CoveragePost } from './story-coverage.ts';

// These labels describe the supplied text, never an outlet's politics or reliability.
export const COVERAGE_FOCUSES = ['Impact', 'Cost', 'Response', 'Timing', 'Implementation', 'Evidence', 'Background', 'Attributed claim'] as const;
export type CoverageFocus = typeof COVERAGE_FOCUSES[number];
export interface CoverageEvidence {
  source: number;
  field: 'title' | 'summary';
  focus: CoverageFocus;
}
export interface CoverageInsights {
  additions: CoverageEvidence[];
  differences: CoverageEvidence[];
  reason?: 'sparse' | 'similar' | 'unrelated' | 'unavailable';
}
export interface CoverageAnalysis {
  // Source 0 is always the reference. Evidence addresses this exact snapshot.
  sources: CoveragePost[];
  total: number;
  insights: CoverageInsights;
  madeAt: number;
}

export const COVERAGE_VERSION = 1;
export const MAX_COVERAGE_SOURCES = 6;
const words = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
// A cheap duplicate filter, not a test of semantic equivalence or factual agreement.
export function coverageOverlap(a: string, b: string): number {
  const x = words(a), y = words(b);
  const intersection = [...x].filter((w) => y.has(w)).length;
  return x.size + y.size ? intersection / (x.size + y.size - intersection) : 1;
}

export function coverageSources(posts: readonly CoveragePost[], baseline: string): CoveragePost[] {
  const all = newestOutlets(posts);
  const reference = all.find((p) => p.link === baseline);
  if (!reference) return [];
  // Preserve the summary selector's existing behavior. Only this feature fixes the reference in slot 0.
  return [reference, ...pickOutlets(all.filter((p) => p.outlet !== reference.outlet), MAX_COVERAGE_SOURCES - 1)]
    .map((p) => ({ ...p, title: p.title.slice(0, 200), summary: p.summary.slice(0, 400) }));
}

export const coverageHasText = (posts: readonly CoveragePost[]): boolean =>
  posts.filter((p) => words(p.summary).size >= 6).length >= 2;

// The model selects existing fields and a small vocabulary. It cannot supply a paraphrase, URL, quote fragment,
// number, or a verdict about agreement. Display the whole selected field to preserve negation and attribution.
export function parseCoverageInsights(reply: string, sources: readonly CoveragePost[]): CoverageInsights {
  const empty = (reason: CoverageInsights['reason']): CoverageInsights => ({ additions: [], differences: [], reason });
  if (reply.length > 12000 || sources.length < 2) return empty('unavailable');
  let parsed: { sameEvent?: unknown; additions?: unknown; differences?: unknown };
  try {
    parsed = JSON.parse(reply.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
    if (!parsed || typeof parsed !== 'object') return empty('unavailable');
  } catch { return empty('unavailable'); }
  if (parsed.sameEvent === false) return empty('unrelated');
  if (parsed.sameEvent !== true || !Array.isArray(parsed.additions) || !Array.isArray(parsed.differences)) return empty('unavailable');
  const validate = (input: unknown, addition: boolean): CoverageEvidence[] => {
    if (!Array.isArray(input) || input.length > 12) return [];
    const seen = new Set<number>();
    const evidence: CoverageEvidence[] = [];
    for (const item of input) {
      if (!item || typeof item !== 'object') continue;
      const { source, field, focus } = item as CoverageEvidence;
      if (!Number.isInteger(source) || source < 0 || source >= sources.length || seen.has(source)) continue;
      if ((field !== 'title' && field !== 'summary') || !COVERAGE_FOCUSES.includes(focus)) continue;
      const text = sources[source]![field].trim();
      if (words(text).size < 6) continue;
      if (addition && (source === 0 || coverageOverlap(text, `${sources[0]!.title} ${sources[0]!.summary}`) >= 0.65)) continue;
      if (evidence.some((e) => coverageOverlap(text, sources[e.source]![e.field]) >= 0.8)) continue;
      seen.add(source);
      evidence.push({ source, field, focus });
    }
    return evidence;
  };
  const additions = validate(parsed.additions, true).slice(0, 2);
  const compared = validate(parsed.differences, false).slice(0, 4);
  // A single perspective, or the same frame repeated, does not establish a difference in emphasis.
  const differences = new Set(compared.map((e) => e.focus)).size >= 2 ? compared : [];
  return { additions, differences, ...(!additions.length && !differences.length ? { reason: 'similar' as const } : {}) };
}
