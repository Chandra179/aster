/// <reference types="vite/client" />
import { useJobs } from "./use-jobs";
import { IntelligencePage } from "./intelligence";
import { useState, type FormEvent } from "react";
import { ArrowUpRight, Bookmark, ChevronDown, Search } from "lucide-react";
import type { Item } from "../../types";
import { Insights, type Report } from "./insights";
import { jobPay, type Compensation } from "./salary";
import "./jobs.css";

type Job = {
  id: string;
  title: string;
  company?: string;
  source: string;
  url: string;
  apply_url?: string;
  description?: string;
  workplace_type?: string;
  employment_type?: string;
  location?: string;
  tags?: string[];
  published_at?: string;
  updated_at?: string;
  eligible_countries?: string[];
  salary?: Compensation;
  experience?: { minimum_required_months?: number };
  analysis?: Record<
    "duties" | "required_qualifications" | "preferred_qualifications",
    string[] | null
  >;
};
type Results = {
  jobs: Job[];
  pagination: {
    page: number;
    total: number;
    total_pages: number;
    has_next: boolean;
  };
  sources?: { source: string; status: string }[];
};
type Platforms = {
  roles: string[];
  themes: Record<string, string>;
  platforms: { id: string; name: string }[];
};
type Props = {
  onSearch?: (term: string) => void;
  saved: Item[];
  onSave: (item: Item) => void;
};

function snapshot(job: Job): Item {
  return {
    id: "jobs:" + job.id,
    kind: "jobs",
    title: job.title,
    source: job.company || job.source,
    url: job.url,
    location: job.location,
    published: job.published_at || job.updated_at || "",
    description: job.description || "",
    topics: ["Jobs", ...(job.tags || [])],
    details: { job },
  };
}

function Listing({ job, saved, onSave }: Props & { job: Job }) {
  const pay = jobPay(job);
  const selected = saved.some((i) => i.id === "jobs:" + job.id);
  const months = job.experience?.minimum_required_months;
  const terms = [
    job.location,
    job.workplace_type,
    job.employment_type,
    months !== undefined
      ? months === 0
        ? "No experience"
        : months % 12 === 0
          ? months / 12 + "+ years"
          : months + "+ months"
      : null,
  ].filter(Boolean);
  const published = job.published_at ?? job.updated_at;
  return (
    <article className="aj-listing">
      <div className="aj-row">
        <span className="aj-company">{job.company || job.source}</span>
        <small>
          {published &&
            new Date(published).toLocaleDateString(undefined, {
              month: "short",
              day: "numeric",
            })}
        </small>
        <button
          type="button"
          className="aj-save"
          aria-label={(selected ? "Unsave " : "Save ") + job.title}
          aria-pressed={selected}
          onClick={() => onSave(snapshot(job))}
        >
          <Bookmark size={18} fill={selected ? "currentColor" : "none"} />
        </button>
      </div>
      <h3>{job.title}</h3>
      <p>{terms.join(" · ")}</p>
      {pay && <strong title={pay.note}>{pay.value}</strong>}
      <details>
        <summary>
          View details <ChevronDown size={15} />
        </summary>
        <div className="aj-content">
          {job.eligible_countries?.length ? (
            <p>Eligible regions · {job.eligible_countries.join(", ")}</p>
          ) : null}
          {job.tags?.length ? <p>{job.tags.join(" · ")}</p> : null}
          {(
            [
              "duties",
              "required_qualifications",
              "preferred_qualifications",
            ] as const
          ).map((key) => {
            const lines = job.analysis?.[key];
            return lines?.length ? (
              <section key={key}>
                <h4>{key.replaceAll("_", " ")}</h4>
                <ul>
                  {lines.map((line, n) => (
                    <li key={n}>{line}</li>
                  ))}
                </ul>
              </section>
            ) : null;
          })}
          <h4>Original description</h4>
          <p>{job.description || "See original listing for details."}</p>
          {job.source === "demo" ? (
            <small>Example listing · Applications unavailable</small>
          ) : (
            <div className="aj-row">
              <a href={job.url} target="_blank" rel="noreferrer">
                View on {job.source} <ArrowUpRight size={15} />
              </a>
              {job.apply_url && job.apply_url !== job.url && (
                <a href={job.apply_url} target="_blank" rel="noreferrer">
                  Apply <ArrowUpRight size={15} />
                </a>
              )}
            </div>
          )}
        </div>
      </details>
    </article>
  );
}

export default function Jobs(props: Props) {
  const sources = useJobs<Platforms>("sources");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [mode, setMode] = useState<
    "intelligence" | "browse" | "search" | "all" | "software-engineer"
  >("browse");
  const browsing = mode === "browse";
  const path = browsing
    ? "search?page_size=12&page=" + page + "&" + query
    : "insights?search_key=" + mode + (mode === "search" ? "&" + query : "");
  const response = useJobs<Results | Report>(
    mode === "intelligence" ? "" : path,
  );
  const data = response?.value;
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const params = new URLSearchParams();
    new FormData(e.currentTarget).forEach((value, key) => {
      if (String(value).trim()) params.append(key, String(value).trim());
    });
    props.onSearch?.(params.get("q") || params.get("role") || "");
    setQuery(params.toString());
    setPage(1);
    if (!browsing) setMode("search");
  }
  return (
    <div className="aj">
      <div className="aj-tabs">
        {(
          [
            ["browse", "Open roles"],
            ["search", "Search insights"],
            ["all", "Market"],
            ["intelligence", "Role trends"],
            ["software-engineer", "Software engineering"],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={mode === value}
            onClick={() => setMode(value)}
          >
            {label}
          </button>
        ))}
      </div>
      <form
        onSubmit={submit}
        onReset={() => {
          setPage(1);
          setQuery("");
        }}
        hidden={
          mode === "intelligence" ||
          mode === "all" ||
          mode === "software-engineer"
        }
      >
        <div className="aj-query">
          <input
            name="q"
            aria-label="Job keywords"
            type="search"
            placeholder="Job title, company or skill"
            maxLength={200}
          />
          <button type="submit">
            <Search size={16} />
            Search
          </button>
        </div>
        <div className="aj-filters">
          <select name="location" aria-label="Region">
            <option value="">All locations</option>
            {[
              "Indonesia",
              "Worldwide",
              "Asia",
              "Europe",
              "North America",
              "South America",
              "Oceania",
              "Africa",
            ].map((v) => (
              <option key={v} value={v.toLowerCase().replace(" ", "-")}>
                {v}
              </option>
            ))}
          </select>
          <select name="workplace_type" aria-label="Workplace">
            <option value="">Any workplace</option>
            <option value="remote">Remote</option>
            <option value="hybrid">Hybrid</option>
            <option value="onsite">On-site</option>
          </select>
          <select name="recency" aria-label="Activity">
            <option value="">Any time</option>
            <option value="24h">Last 24 hours</option>
            <option value="week">This week</option>
            <option value="month">This month</option>
          </select>
          <select name="job_experience" aria-label="Experience">
            <option value="">Any experience</option>
            <option value="none">No experience</option>
            <option value="internship">Internship</option>
            {[2, 4, 6].map((n) => (
              <option key={n} value={"over-" + n}>
                Over {n} years
              </option>
            ))}
          </select>
        </div>
        <div className="aj-row">
          <details className="aj-more">
            <summary>
              More filters <ChevronDown size={14} />
            </summary>
            <div className="aj-extra">
              <label>
                Role
                <input name="role" maxLength={100} />
              </label>
              <label>
                Company
                <input name="company" maxLength={100} />
              </label>
              <label>
                From
                <input name="posted_from" type="date" />
              </label>
              <label>
                Through
                <input name="posted_to" type="date" />
              </label>
              <label>
                My experience (months)
                <input
                  name="candidate_experience_months"
                  type="number"
                  min={0}
                  max={1200}
                />
              </label>
              <label>
                Minimum required (months)
                <input
                  name="min_required_experience_months"
                  type="number"
                  min={0}
                  max={1200}
                />
              </label>
              <label>
                Sort by
                <select name="sort">
                  <option value="relevance">Relevance</option>
                  <option value="newest">Newest</option>
                </select>
              </label>
            </div>
            <fieldset>
              <legend>Platforms</legend>
              <div className="aj-filters">
                {sources?.value?.platforms.map((s) => (
                  <label key={s.id}>
                    <input type="checkbox" name="source" value={s.id} />{" "}
                    {s.name}
                  </label>
                ))}
              </div>
            </fieldset>
            <button type="submit">Apply filters</button>
          </details>
          <button type="reset">Reset</button>
        </div>
      </form>
      {mode === "intelligence" ? (
        <IntelligencePage
          roles={sources?.value?.roles ?? ["Software Engineer"]}
          themeLabels={sources?.value?.themes ?? {}}
        />
      ) : !response ? (
        <p role="status">Loading jobs…</p>
      ) : response.error ? (
        <p role="alert">{response.error}</p>
      ) : null}
      {data && "days" in data && <Insights report={data} />}
      {data && "jobs" in data && (
        <>
          <div className="aj-row">
            <strong>{data.pagination.total.toLocaleString()} results</strong>
            {data.sources?.some((s) => s.status !== "ready") && (
              <small>Some sources are stale or unavailable</small>
            )}
          </div>
          {!data.jobs.length && (
            <p>No listings found. Try a broader role or reset your filters.</p>
          )}
          {data.jobs.map((job) => (
            <Listing key={job.id} job={job} {...props} />
          ))}
          {data.pagination.total_pages > 1 && (
            <div className="aj-row">
              <button disabled={page <= 1} onClick={() => setPage(page - 1)}>
                Previous
              </button>
              <span>
                {page} / {data.pagination.total_pages}
              </span>
              <button
                disabled={!data.pagination.has_next}
                onClick={() => setPage(page + 1)}
              >
                Next
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
