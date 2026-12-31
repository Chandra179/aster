import { useMemo, useId, useRef, useState, type ReactNode } from "react";
import {
  ArrowUpRight,
  BriefcaseBusiness,
  ChevronDown,
  Download,
  TrendingUp,
  X,
} from "lucide-react";
import { aggregate, type Row, type Intelligence } from "./aggregate";
import { useJobs } from "./use-jobs";
import "./intelligence.css";
const skillLabels: Record<string, string> = {
  aws: "AWS",
  azure: "Azure",
  "c#": "C#",
  "c++": "C++",
  docker: "Docker",
  go: "Go",
  "google-cloud": "Google Cloud",
  java: "Java",
  javascript: "JavaScript",
  kafka: "Kafka",
  kubernetes: "Kubernetes",
  mysql: "MySQL",
  postgresql: "PostgreSQL",
  python: "Python",
  react: "React",
  redis: "Redis",
  sql: "SQL",
  terraform: "Terraform",
  typescript: "TypeScript",
};

function skillLabel(name: string) {
  return skillLabels[name] ?? name;
}
function dateLabel(value: string) {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(value));
}
type Series = { name: string; points: (number | null)[] };
const colors = ["#15724e", "#8171c4", "#df8b35"];
const share = (n: number | undefined, total: number) =>
  total ? (100 * (n ?? 0)) / total : null;
const pct = (n: number | null) =>
  n === null ? "—" : Number(n.toFixed(1)) + "%";
const pp = (n: number | null) =>
  n === null ? "—" : (n > 0 ? "+" : "") + Number(n.toFixed(1)) + " pp";
const rank = (counts: Record<string, number>) =>
  Object.keys(counts).sort(
    (a, b) => counts[b] - counts[a] || a.localeCompare(b),
  );

function Select({
  value,
  options,
  change,
  label,
}: {
  value: string;
  options: string[];
  change: (s: string) => void;
  label: string;
}) {
  return (
    <label className="control">
      {label === "Role" && <BriefcaseBusiness />}
      <span>{skillLabel(value)}</span>
      <ChevronDown />
      <select
        aria-label={label}
        value={value}
        onChange={(e) => change(e.target.value)}
      >
        {options.map((k) => (
          <option key={k} value={k}>
            {skillLabel(k)}
          </option>
        ))}
      </select>
    </label>
  );
}

function Card({
  title,
  subtitle,
  children,
  details,
  wide = false,
}: {
  title: string;
  subtitle: string;
  children: ReactNode;
  details: ReactNode;
  wide?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  return (
    <section className={wide ? "card wide" : "card"}>
      <div className="title">
        <h2>{title}</h2>
        <button
          aria-label={"Explore " + title}
          onClick={() => dialog.current?.showModal()}
        >
          <ArrowUpRight />
        </button>
      </div>
      <p className="sub">{subtitle}</p>
      {children}
      <dialog aria-label={title} ref={dialog}>
        <div className="title">
          <h2>{title}</h2>
          <button aria-label="Close" onClick={() => dialog.current?.close()}>
            <X />
          </button>
        </div>
        <div className="dialog-content">{details}</div>
      </dialog>
    </section>
  );
}

function Table({ rows }: { rows: (string | number)[][] }) {
  return (
    <table>
      <thead>
        <tr>
          {rows[0].map((h) => (
            <th key={h}>{h}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.slice(1).map((row, i) => (
          <tr key={i}>
            {row.map((v, j) => (
              <td key={j}>{v}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Lines({
  points,
  color,
  max,
  area,
  large,
}: {
  points: Series["points"];
  color: string;
  max: number;
  area?: string;
  large?: boolean;
}) {
  const x = (i: number) => (100 * i) / (points.length - 1);
  return (
    <>
      {points.map((v, i) => {
        if (v === null) return null;
        const y = 100 - (v * 100) / max,
          next = points[i + 1];
        return (
          <g key={i}>
            {next != null && (
              <>
                {area && (
                  <polygon
                    points={[
                      x(i),
                      100,
                      x(i),
                      y,
                      x(i + 1),
                      100 - (next * 100) / max,
                      x(i + 1),
                      100,
                    ].join(" ")}
                    fill={"url(#" + area + ")"}
                  />
                )}
                <line
                  x1={x(i)}
                  y1={y}
                  x2={x(i + 1)}
                  y2={100 - (next * 100) / max}
                  stroke={color}
                  strokeWidth={large ? 2.8 : 2}
                  strokeLinecap="round"
                  vectorEffect="non-scaling-stroke"
                />
              </>
            )}
            {next == null && (
              <line
                x1={x(i)}
                x2={x(i) + 0.01}
                y1={y}
                y2={y}
                stroke={color}
                strokeLinecap="round"
                strokeWidth={large ? 8 : 3}
                vectorEffect="non-scaling-stroke"
              />
            )}
          </g>
        );
      })}
    </>
  );
}

function Chart({ series, dates }: { series: Series[]; dates: string[] }) {
  const id = useId();
  const [hidden, setHidden] = useState<string[]>([]);
  const [cursor, setCursor] = useState<number>();
  const max =
    20 *
    Math.max(
      1,
      Math.ceil(
        Math.max(...series.flatMap((s) => s.points.map((v) => v ?? 0))) / 20,
      ),
    );
  const active = series.filter((s) => !hidden.includes(s.name));
  return (
    <>
      <div className="legend">
        {series.map(({ name, points }, i) => (
          <button
            key={name}
            aria-pressed={!hidden.includes(name)}
            onClick={() =>
              setHidden(
                hidden.includes(name)
                  ? hidden.filter((n) => n !== name)
                  : active.length === 1
                    ? []
                    : [...hidden, name],
              )
            }
          >
            <i className="dot" style={{ background: colors[i] }} />
            {name} <b>{pct(points.at(-1) ?? null)}</b>
          </button>
        ))}
      </div>
      <div
        className="plot"
        tabIndex={0}
        aria-label="Posting share by week ending. Explore with left and right arrows."
        onPointerMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setCursor(
            Math.max(
              0,
              Math.min(
                dates.length - 1,
                Math.round(
                  ((e.clientX - r.left) / r.width) * (dates.length - 1),
                ),
              ),
            ),
          );
        }}
        onPointerLeave={() => setCursor(undefined)}
        onBlur={() => setCursor(undefined)}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight" || e.key === "ArrowLeft")
            setCursor(
              Math.min(
                dates.length - 1,
                Math.max(0, (cursor ?? 0) + (e.key === "ArrowRight" ? 1 : -1)),
              ),
            );
        }}
      >
        {[0, 1, 2, 3, 4].map((i) => (
          <span className="tick" key={i} style={{ top: i * 25 + "%" }}>
            <span>{max - (i * max) / 4}%</span>
          </span>
        ))}
        {[0, 1, 2, 3].map((i) => {
          const j = Math.round((i * (dates.length - 1)) / 3);
          return (
            <span
              key={j}
              className="date"
              style={{ left: (j * 100) / (dates.length - 1) + "%" }}
            >
              {dateLabel(dates[j])}
            </span>
          );
        })}
        <svg viewBox="0 0 100 100" preserveAspectRatio="none">
          <defs>
            <linearGradient id={id} x2="0%" y2="100%">
              <stop stopColor="#73be90" stopOpacity=".28" />
              <stop offset="1" stopColor="#8bc7a0" stopOpacity="0" />
            </linearGradient>
          </defs>
          {series.map((s, i) =>
            hidden.includes(s.name) ? null : (
              <Lines
                large
                key={s.name}
                points={s.points}
                color={colors[i]}
                max={max}
                area={i === 0 ? id : undefined}
              />
            ),
          )}
        </svg>
        {cursor !== undefined && (
          <div
            className="tip"
            style={cursor < dates.length / 2 ? { right: 0 } : { left: 0 }}
          >
            Week ending {dateLabel(dates[cursor])}
            {active.map((s) => (
              <div key={s.name}>
                {s.name} {pct(s.points[cursor])}
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}

function csv(rows: (string | number)[][]) {
  const content = rows
    .map((row) =>
      row.map((v) => '"' + String(v).replaceAll('"', '""') + '"').join(","),
    )
    .join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([content], { type: "text/csv" }));
  a.download = "jobs-intelligence.csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function report(
  data: Intelligence,
  selected: string,
  themeLabels: Record<string, string>,
) {
  const { current, previous, levels, weekly, quality } = data;
  const skills = rank(current.skills);
  const anchor = skills.includes(selected) ? selected : skills[0];
  const partners = data.pairs[anchor] ?? {};
  const pairs = rank(partners).map((k) => [
    skillLabel(k),
    partners[k],
    pct(share(partners[k], current.skills[anchor])),
  ]);
  const matrix = skills.map((key) => [
    skillLabel(key),
    ...Object.values(levels).map((v) => pct(share(v.skills[key], v.posts))),
  ]);
  const tasks = [
    ...new Set([...rank(current.duties), ...rank(previous.duties)]),
  ]
    .map((key) => {
      const before = share(previous.duties[key], previous.analyzed),
        now = share(current.duties[key], current.analyzed);
      return {
        key,
        name: themeLabels[key] ?? key,
        before,
        now,
        change: before === null || now === null ? null : now - before,
        points: weekly.map((w) => share(w.duties[key], w.analyzed)),
      };
    })
    .sort(
      (a, b) =>
        (b.change ?? 0) - (a.change ?? 0) || (b.now ?? 0) - (a.now ?? 0),
    );
  const trends = skills
    .map((key) => {
      const points = weekly.map((w) => share(w.skills[key], w.posts));
      const first = points[0],
        last = points.at(-1);
      return {
        name: skillLabel(key),
        points,
        delta: first === null || last == null ? null : last - first,
      };
    })
    .sort((a, b) => (b.delta ?? 0) - (a.delta ?? 0));
  const coverage: Record<string, number> = {
    "Descriptions available": current.analyzed,
    "Duties identified": quality.duties,
    "Qualifications identified": quality.qualifications,
    "Known duty themes": quality.matched,
  };
  const tables = [
    [
      ["Skill", "First week", "Last week", "Change"],
      ...trends.map((t) => [
        t.name,
        pct(t.points[0]),
        pct(t.points.at(-1) ?? null),
        pp(t.delta),
      ]),
    ],
    [["With " + (skillLabel(anchor) ?? "skill"), "Posts", "Share"], ...pairs],
    [["Skill", ...Object.keys(levels)], ...matrix],
    [
      ["Responsibility", "Prior", "Now", "Change"],
      ...tasks.map((t) => [t.name, pct(t.before), pct(t.now), pp(t.change)]),
    ],
    [
      ["Coverage", "Posts", "Share"],
      ...Object.entries(coverage).map(([k, n]) => [
        k,
        n,
        pct(share(n, current.posts)),
      ]),
    ],
  ];
  return { skills, anchor, partners, matrix, tasks, trends, coverage, tables };
}

export function IntelligencePage({
  roles,
  themeLabels,
}: {
  roles: string[];
  themeLabels: Record<string, string>;
}) {
  const [role, setRole] = useState("Software Engineer");
  const [weeks, setWeeks] = useState(12);
  const [selected, setSelected] = useState("");
  const response = useJobs<{ rows: Row[]; now: number }>(
    "insights?search_key=intelligence&role=" +
      encodeURIComponent(role) +
      "&weeks=" +
      weeks,
  );
  const loading = !response,
    error = response?.error;
  const value = response?.value;
  const data = useMemo(
    () => (value ? aggregate(value.rows, weeks, value.now) : undefined),
    [value, weeks],
  );
  const r = data && report(data, selected, themeLabels);
  const top = r?.trends[0];
  const available = !!data?.current.posts;
  const empty = (
    <p className="panel-empty">No matching evidence in this period.</p>
  );
  return (
    <div className="intelligence">
      <header>
        <div>
          <h1>Market intelligence</h1>
          <p>
            {data
              ? data.current.posts.toLocaleString() +
                " postings · " +
                data.companies.toLocaleString() +
                " companies · All locations"
              : role}
          </p>
        </div>
        {available && r && data && (
          <button
            aria-label="Export CSV"
            onClick={() =>
              csv([
                [role, data.start, data.end],
                ...r.tables.flatMap((t) => [[], ...t]),
                [],
                ["Week ending", "Postings", ...r.skills.map(skillLabel)],
                ...data.weekly.map((w) => [
                  w.end,
                  w.posts,
                  ...r.skills.map((k) => w.skills[k] ?? 0),
                ]),
              ])
            }
          >
            <Download />
            <span>Export CSV</span>
          </button>
        )}
      </header>
      <div className="toolbar">
        <Select label="Role" value={role} options={roles} change={setRole} />
        <div className="row period">
          <span>
            {data && dateLabel(data.start) + " – " + dateLabel(data.end)}
          </span>
          <div className="segment">
            {[4, 8, 12].map((n) => (
              <button
                key={n}
                className={weeks === n ? "active" : ""}
                aria-pressed={weeks === n}
                onClick={() => setWeeks(n)}
              >
                {n} weeks
              </button>
            ))}
          </div>
        </div>
      </div>
      {loading && <p>Loading role trends…</p>}
      {error && <p role="alert">Could not load intelligence.</p>}
      {data && !available && (
        <p>
          No dated postings for this role. Try a different role or time range.
        </p>
      )}
      {data && available && r && (
        <div className="panels">
          <Card
            title="Emerging skills"
            subtitle="Weekly share of postings mentioning each skill"
            details={
              <>
                <p>
                  Ranked by change in percentage points (pp) between the first
                  and last weeks. Gaps indicate missing weeks.
                </p>
                <Table rows={r.tables[0]} />
                <Table
                  rows={[
                    ["Week ending", "Postings"],
                    ...data.weekly.map((w) => [dateLabel(w.end), w.posts]),
                  ]}
                />
              </>
            }
          >
            {top ? (
              <>
                <Chart
                  series={r.trends.slice(0, 3)}
                  dates={data.weekly.map((w) => w.end)}
                />
                <div className="insight">
                  <TrendingUp />
                  <span>
                    {top.delta === null ? (
                      "Showing frequent skills. The first or last week has no postings."
                    ) : (
                      <>
                        <b>{top.name}</b> went from <b>{pct(top.points[0])}</b>{" "}
                        to <b>{pct(top.points.at(-1) ?? null)}</b> of postings.
                      </>
                    )}
                  </span>
                </div>
              </>
            ) : (
              empty
            )}
          </Card>
          <Card
            title="Skill combinations"
            subtitle="Skills employers frequently mention together"
            details={
              <>
                <p>
                  Each posting counts once per pair. Shares use postings that
                  mention the selected skill.
                </p>
                <Table rows={r.tables[1]} />
              </>
            }
          >
            {r.anchor && (
              <div className="pairSelect">
                Paired with{" "}
                <Select
                  value={r.anchor}
                  label="Primary skill"
                  options={r.skills}
                  change={setSelected}
                />
              </div>
            )}
            {Object.keys(r.partners).length ? (
              <div className="pairs">
                {rank(r.partners)
                  .slice(0, 5)
                  .map((k) => {
                    const v = share(
                      r.partners[k],
                      data.current.skills[r.anchor],
                    );
                    return (
                      <div className="pair" key={k}>
                        <span>{skillLabel(k)}</span>
                        <div className="track">
                          <i style={{ width: pct(v) }} />
                        </div>
                        <b>{pct(v)}</b>
                      </div>
                    );
                  })}
              </div>
            ) : (
              empty
            )}
            {r.anchor && (
              <div className="note">
                Based on <b>{data.current.skills[r.anchor]}</b> postings
                mentioning {skillLabel(r.anchor)}.
              </div>
            )}
          </Card>
          <Card
            title="Skills by seniority"
            subtitle="Share of postings at each level that mention a skill"
            details={
              <>
                <p>
                  Based on explicit title signals only. Unclear levels are
                  excluded. A dash means no postings.
                </p>
                <p>
                  {Object.entries(data.levels)
                    .map(([k, v]) => k + " " + v.posts)
                    .join(" · ")}
                </p>
                <Table rows={r.tables[2]} />
              </>
            }
          >
            {r.matrix.length ? (
              <table>
                <thead>
                  <tr>
                    {r.tables[2][0].map((k) => (
                      <th key={k}>{k}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {r.matrix.slice(0, 5).map(([name, ...values]) => (
                    <tr key={name}>
                      <td>{name}</td>
                      {values.map((v, i) => {
                        const n = parseFloat(v);
                        return (
                          <td
                            key={i}
                            style={{
                              background:
                                n > 60
                                  ? "#206749"
                                  : n > 48
                                    ? "#83be9c"
                                    : n > 32
                                      ? "#b4dbc0"
                                      : n > 16
                                        ? "#d5ead9"
                                        : "#eff5ee",
                              color: n > 60 ? "white" : "#153b2c",
                            }}
                          >
                            {v}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              empty
            )}
          </Card>
          <Card
            title="Responsibility trends"
            subtitle={
              "Share of analyzed posts vs. the prior " + weeks + " weeks"
            }
            details={
              <>
                <p>
                  {data.current.analyzed} descriptions now ·{" "}
                  {data.previous.analyzed} previously. Changes in percentage
                  points (pp).
                </p>
                <Table rows={r.tables[3]} />
                {r.tasks.map(
                  (t) =>
                    data.examples[t.key] && (
                      <p key={t.key}>
                        <strong>{t.name}</strong>
                        <br />“{data.examples[t.key]}”
                      </p>
                    ),
                )}
              </>
            }
          >
            {r.tasks.length ? (
              <>
                <div className="trend head">
                  <span>Responsibility</span>
                  <span>Trend</span>
                  <span>Change</span>
                </div>
                {r.tasks.slice(0, 5).map((t) => (
                  <div className="trend" key={t.key}>
                    <span>{t.name}</span>
                    <svg
                      viewBox="0 0 100 100"
                      preserveAspectRatio="none"
                      aria-label={pct(t.now)}
                    >
                      <Lines
                        points={t.points}
                        max={Math.max(1, ...t.points.map((n) => n ?? 0))}
                        color={(t.change ?? 0) < 0 ? "#c77c44" : "#388561"}
                      />
                    </svg>
                    <b className={(t.change ?? 0) < 0 ? "neg" : ""}>
                      {pp(t.change)}
                    </b>
                  </div>
                ))}
                {!data.previous.analyzed && (
                  <div className="sub">
                    No previous descriptions for comparison.
                  </div>
                )}
              </>
            ) : (
              empty
            )}
          </Card>
          <Card
            wide
            title="Extraction quality"
            subtitle="Coverage across all selected postings, including jobs without descriptions"
            details={
              <>
                <Table rows={r.tables[4]} />
                <p>
                  {data.quality.observed} posts have saved observations.{" "}
                  {data.quality.duties - data.quality.matched} postings have
                  duties without a tracked theme.
                </p>
                <p>
                  Coverage shows how often the parser found evidence. Measuring
                  accuracy requires human review.
                </p>
              </>
            }
          >
            <div className="quality">
              {Object.entries(r.coverage).map(([n, v]) => {
                const value = share(v, data.current.posts);
                return (
                  <div key={n}>
                    <small>{n}</small>
                    <strong>{pct(value)}</strong>
                    <div
                      className={"track " + ((value ?? 0) < 80 ? "warn" : "")}
                    >
                      <i style={{ width: pct(value) }} />
                    </div>
                  </div>
                );
              })}
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}
