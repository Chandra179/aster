type Counts = Record<string, number>;
const bucket = () => ({
  posts: 0,
  analyzed: 0,
  skills: {} as Counts,
  duties: {} as Counts,
});
export type Row = {
  day: string;
  title: string;
  company: string | null;
  skills: string[] | null;
  observation: {
    responsibilities?: Record<string, string>;
    has_description?: boolean;
    has_responsibility_candidates?: boolean;
  };
  qualified: boolean;
};
const dayMs = 86400000;

function seniority(title: string) {
  const role = (title ?? "").split(" @ ")[0];
  if (/\b(?:lead generation|staff accountant|staff nurse)\b/i.test(role))
    return;
  const senior = /\b(?:senior|sr|principal|staff|lead|expert)\b/i.test(role);
  const junior = /\b(?:junior|jr|graduate|entry|intern|trainee)\b/i.test(role);
  const mid = /\b(?:mid|intermediate|medior|ii)\b/i.test(role);
  if ([senior, junior, mid].filter(Boolean).length !== 1) return;
  return senior ? "Senior" : junior ? "Junior" : "Mid-level";
}

function count(group: Counts, key: string) {
  group[key] = (group[key] ?? 0) + 1;
}

// End yesterday in UTC so both windows contain complete days.
export function aggregate(rows: Iterable<Row>, weeks: number, now: number) {
  const end = Math.floor(now / dayMs);
  const start = end - weeks * 7;
  const date = (day: number) =>
    new Date(day * dayMs).toISOString().slice(0, 10);
  const weekly = Array.from({ length: weeks }, (_, i) => ({
    ...bucket(),
    end: date(start + 7 * i + 6),
  }));
  const current = bucket(),
    previous = bucket();
  const levels = { Junior: bucket(), "Mid-level": bucket(), Senior: bucket() };
  const pairs: Record<string, Counts> = {};
  const examples: Record<string, string> = {};
  const companies = new Set<string>();
  let duties = 0,
    qualifications = 0,
    matched = 0,
    observed = 0;
  for (const row of rows) {
    const offset = Date.parse(row.day) / dayMs - start;
    if (!(offset >= -weeks * 7 && offset < weeks * 7)) continue;

    const observation = row.observation;
    const themes = Object.keys(observation?.responsibilities ?? {});
    // Only compare tracked responsibilities among postings with evidence.
    const skills = new Set<string>(row.skills ?? []);
    function add(group: ReturnType<typeof bucket>) {
      group.posts++;
      if (observation?.has_description) {
        group.analyzed++;
        for (const key of themes) count(group.duties, key);
      }
      for (const skill of skills) count(group.skills, skill);
    }
    if (offset < 0) {
      add(previous);
      continue;
    }
    add(current);
    add(weekly[Math.floor(offset / 7)]);
    if (row.company) companies.add(row.company);
    const level = seniority(row.title);
    if (level) add(levels[level]);
    for (const a of skills) {
      const group = (pairs[a] ??= {});
      for (const b of skills) if (a !== b) count(group, b);
    }
    if (observation) observed++;
    if (observation?.has_responsibility_candidates) duties++;
    if (row.qualified) qualifications++;
    if (themes.length) matched++;
    for (const key of themes)
      examples[key] ??= observation.responsibilities![key];
  }
  return {
    start: date(start),
    end: date(end - 1),
    companies: companies.size,
    current,
    previous,
    weekly,
    pairs,
    levels,
    examples,
    quality: { observed, duties, qualifications, matched },
  };
}

export type Intelligence = ReturnType<typeof aggregate>;
