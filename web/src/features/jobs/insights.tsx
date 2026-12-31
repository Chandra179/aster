import { ChevronDown } from "lucide-react";
type Counts = Record<string, number>;
type Theme = {
  posts: number;
  examples: { excerpt: string; source_url: string }[];
};
const themes = [
  "responsibilities",
  "experience",
  "required_education",
  "preferred_education",
  "required_qualifications",
  "preferred_qualifications",
] as const;
type Payload = {
  total_posts: number;
  function_counts: Counts;
  industry_counts: Counts;
  skill_counts: Counts;
  roles?: Record<
    string,
    { posts: number; analyzed: number; skill_counts: Counts }
  >;
} & Partial<Record<(typeof themes)[number], Record<string, Theme>>>;
export type Report = { days: { post_date: string; payload: Payload }[] };

function add(dest: Counts, src: Counts) {
  for (const [name, count] of Object.entries(src))
    dest[name] = (dest[name] || 0) + count;
}
function Breakdown({
  title,
  counts,
  base,
}: {
  title: string;
  counts: Counts;
  base?: number;
}) {
  const sorted = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  if (!sorted.length) return null;
  return (
    <section className="aj-breakdown">
      <h4>{title}</h4>
      {sorted.map(([name, count]) => (
        <div className="aj-meter" key={name}>
          <span>{name.replaceAll("-", " ")}</span>
          <meter value={count} max={sorted[0][1]} />
          <b>
            {count}
            {base ? " · " + Math.round((100 * count) / base) + "%" : ""}
          </b>
        </div>
      ))}
    </section>
  );
}

export function Insights({ report }: { report: Report }) {
  const skills: Counts = {},
    industries: Counts = {},
    functions: Counts = {};
  const roles: NonNullable<Payload["roles"]> = {};
  let total = 0;
  for (const { payload } of report.days) {
    total += payload.total_posts;
    add(functions, payload.function_counts);
    add(industries, payload.industry_counts);
    add(skills, payload.skill_counts);
    for (const [role, data] of Object.entries(payload.roles ?? {})) {
      const stat = (roles[role] ??= {
        posts: 0,
        analyzed: 0,
        skill_counts: {},
      });
      stat.posts += data.posts;
      stat.analyzed += data.analyzed;
      add(stat.skill_counts, data.skill_counts);
    }
  }
  if (!total)
    return (
      <p>
        No dated jobs in this period. Insights use up to 30 days of listings.
      </p>
    );
  const daily = Object.fromEntries(
    report.days.map((d) => [d.post_date, d.payload.total_posts]),
  );
  const peak = Math.max(...Object.values(daily));
  return (
    <article className="aj-report">
      <h3>{total.toLocaleString()} postings</h3>
      <p>Up to 30 days · Dated listings only</p>
      <details open>
        <summary>
          Daily activity <ChevronDown size={15} />
        </summary>
        {Object.entries(daily).map(([date, count]) => (
          <div className="aj-meter" key={date}>
            <span>{date}</span>
            <meter value={count} max={peak} />
            <b>{count}</b>
          </div>
        ))}
      </details>
      <div className="aj-columns">
        <Breakdown title="Functions" counts={functions} />
        <Breakdown title="Industries" counts={industries} />
        <Breakdown title="Skills" counts={skills} />
      </div>
      {Object.entries(roles)
        .sort((a, b) => b[1].posts - a[1].posts)
        .map(([name, r]) => (
          <details key={name}>
            <summary>
              {name.replaceAll("-", " ")} · {r.posts} <ChevronDown size={15} />
            </summary>
            <p>
              {r.analyzed} descriptions analyzed · Percentage of these listings
              mentioning each skill
            </p>
            <Breakdown
              title="Skill mentions"
              counts={r.skill_counts}
              base={r.analyzed}
            />
          </details>
        ))}
      {themes.map((key) => {
        const all: Record<string, Theme> = {};
        for (const { payload } of report.days)
          for (const [name, data] of Object.entries(payload[key] ?? {})) {
            const entry = (all[name] ??= { posts: 0, examples: [] });
            entry.posts += data.posts;
            entry.examples.push(...data.examples);
          }
        return Object.keys(all).length ? (
          <details key={key}>
            <summary>
              {key.replaceAll("_", " ")} <ChevronDown size={15} />
            </summary>
            {Object.entries(all)
              .sort((a, b) => b[1].posts - a[1].posts)
              .map(([name, t]) => (
                <section key={name}>
                  <h4>
                    {name.replaceAll("-", " ")} · {t.posts}
                  </h4>
                  {t.examples.slice(0, 2).map((e, i) => (
                    <p key={i}>
                      <a target="_blank" rel="noreferrer" href={e.source_url}>
                        {e.excerpt}
                      </a>
                    </p>
                  ))}
                </section>
              ))}
          </details>
        ) : null;
      })}
    </article>
  );
}
