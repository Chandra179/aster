import { useEffect, useState, useRef } from "react";
import { ArrowUpRight, Bookmark, Check, EyeOff, Search } from "lucide-react";
import { api } from "../api";
import { matchesItem, contextLine, safeURL, toggle } from "../reader";
import type { Item, Reader } from "../types";
type ResponseData = { items: Item[]; worth: Item[]; missing: string[] };
type Props = {
  mode: string;
  q: string;
  reader: Reader;
  update: (r: Reader) => void;
  onSave: (i: Item) => void;
  signedIn: boolean;
  more: boolean;
  settings: () => void;
  onSearch: (term: string) => void;
};
function age(item: Item) {
  const date = new Date(item.published);
  if (!date.getTime() || date.getFullYear() < 2) return "";
  if (item.kind === "books") return String(date.getFullYear());
  const mins = Math.max(1, Math.round((Date.now() - date.getTime()) / 60000));
  return mins < 60
    ? mins + "m"
    : mins < 1440
      ? Math.floor(mins / 60) + "h"
      : date.toLocaleDateString();
}
type Discussion = { author: string; link: string };
function Discussions({ posts }: { posts: Discussion[] }) {
  return (
    <>
      {posts.map((p) => (
        <a key={p.link} href={safeURL(p.link)} target="_blank" rel="noreferrer">
          {p.author} ↗
        </a>
      ))}
    </>
  );
}
function Activity({ url }: { url: string }) {
  const [result, set] = useState<{
    accounts: number;
    covered: boolean;
    posts: Discussion[];
  } | null>();
  async function check() {
    try {
      set(
        await api<{ accounts: number; covered: boolean; posts: Discussion[] }>(
          "social/activity?" + new URLSearchParams({ url }),
        ),
      );
    } catch {
      set(null);
    }
  }
  return result ? (
    <div className="activity">
      <b>{result.accounts} accounts discussing this</b>
      {!result.covered && <span>Limited coverage</span>}
      <Discussions posts={result.posts ?? []} />
    </div>
  ) : (
    <button onClick={check}>
      {result === null ? "Retry activity" : "Check Bluesky discussions"}
    </button>
  );
}
function Card({ item, props }: { item: Item; props: Props }) {
  const { reader: r, update, onSave } = props;
  const description = contextLine(item);
  const reason = item.reason?.replace(/^Following /, "");
  const showReason =
    reason &&
    !reason.startsWith("Recent in ") &&
    reason.toLowerCase() !== description.toLowerCase();
  const social =
    item.kind === "social" && !item.details?.accounts && item.description;
  const title = social ? item.description : item.title;
  const saved = r.saved.some((s) => s.id === item.id),
    read = r.read.includes(item.id);
  const [open, expand] = useState(false);
  const external = item.details?.external as
    { url: string; title: string } | undefined;
  const discussions = (item.details?.posts ?? []) as Discussion[];
  const coverage = Object.entries(
    (item.details?.coverage ?? {}) as Record<string, string>,
  );
  const details = item.details?.job as
    { salary?: { text?: string }; apply_url?: string } | undefined;
  const access = (item.details?.access_options ?? []) as {
    url: string;
    format?: string;
    provider?: string;
  }[];
  const mark = () =>
    update({ ...r, read: toggle(r.read, item.id).slice(-3000) });
  const card = useRef<HTMLElement>(null);
  useEffect(() => {
    const node = card.current;
    if (!r.autoRead || read || !node) return;
    let appeared = false;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) appeared = true;
      else if (appeared && entry.boundingClientRect.bottom < 0) {
        observer.disconnect();
        update({ ...r, read: [...r.read, item.id].slice(-3000) });
      }
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [item.id, r, read, update]);
  return (
    <article ref={card} className={"story " + (read ? "read" : "")}>
      <div className="storytext">
        <div className="byline">
          <span className={"source-mark " + item.kind} aria-hidden="true">
            {item.source.slice(0, 1).toUpperCase()}
          </span>
          <b>{item.source}</b>
          <span className="kind">{item.kind}</span>
          {age(item) && <span>{age(item)}</span>}
          {item.details?.trust === "state" && <span>State media</span>}
          {item.details?.trust === "promotional" && <span>Promotional</span>}
        </div>
        <button
          className={social && !open ? "storytitle excerpt" : "storytitle"}
          aria-expanded={open}
          onClick={() => expand(!open)}
        >
          {title}
        </button>
        <div className="storyfoot">
          {coverage.length > 1 && (
            <button onClick={() => expand(!open)}>
              {coverage.length} sources
            </button>
          )}
          {description && <span>{description}</span>}
          {showReason && <button onClick={props.settings}>{reason}</button>}
          {!description && !showReason && coverage.length <= 1 && (
            <button onClick={() => expand(!open)}>Details</button>
          )}
        </div>
        {open && (
          <div className="more">
            {!social && item.description !== description && (
              <p>{item.description}</p>
            )}
            {safeURL(details?.apply_url || item.url) && (
              <a
                href={safeURL(details?.apply_url || item.url)}
                target="_blank"
                rel="noreferrer"
                onClick={() => {
                  if (!read) mark();
                }}
              >
                Open {item.kind === "jobs" ? "listing" : "source"}{" "}
                <ArrowUpRight size={14} />
              </a>
            )}
            {external && (
              <a href={safeURL(external.url)} target="_blank" rel="noreferrer">
                {external.title || external.url} ↗
              </a>
            )}
            <Discussions posts={discussions} />
            {item.kind === "news" && item.details?.lane !== "private" && (
              <Activity url={item.url} />
            )}
            {details?.salary?.text && <b>{details.salary.text}</b>}
            {coverage.length > 1 &&
              coverage.map(([label, url]) => (
                <a
                  key={label}
                  href={safeURL(url)}
                  target="_blank"
                  rel="noreferrer"
                >
                  {label} ↗
                </a>
              ))}
            {access.map((o, i) => (
              <a key={i} href={safeURL(o.url)} target="_blank" rel="noreferrer">
                {o.provider} {o.format} ↗
              </a>
            ))}
            <div className="chips">
              <button onClick={mark}>
                <Check size={13} />
                {read ? "Mark unread" : "Mark read"}
              </button>
              <button
                onClick={() =>
                  update({
                    ...r,
                    profile: {
                      ...r.profile,
                      muted: toggle(r.profile.muted, item.source),
                    },
                  })
                }
              >
                <EyeOff size={13} />
                Mute {item.source}
              </button>
            </div>
          </div>
        )}
      </div>
      <button
        className="icon save"
        aria-label={(saved ? "Unsave " : "Save ") + item.title}
        aria-pressed={saved}
        onClick={() => onSave(item)}
      >
        <Bookmark size={19} fill={saved ? "currentColor" : "none"} />
      </button>
    </article>
  );
}
function List({
  query,
  props,
  kind,
  filter,
  feed,
  extra,
}: {
  query: string;
  props: Props;
  kind: string;
  filter: string;
  feed: string;
  extra: string;
}) {
  const { mode, q, reader } = props;
  const [data, set] = useState<ResponseData>();
  const [pending, offer] = useState<ResponseData>();
  const [error, fail] = useState(false);
  const [area, region] = useState(""),
    [keyword, topic] = useState("");
  const [limit, more] = useState(10);
  const [status, only] = useState("all"),
    [sort, order] = useState("default");
  const [retry, again] = useState(0);
  const profile = JSON.stringify(reader.profile);
  useEffect(() => {
    if (mode === "saved") return;
    let live = true,
      signature = "";
    async function load() {
      try {
        let next: ResponseData;
        if (mode === "news" || mode === "social") {
          const params = new URLSearchParams(extra);
          if (q) params.set("q", q);
          if (filter) params.set(mode === "news" ? "lane" : "region", filter);
          const path =
            mode +
            "/" +
            (params.get("view") || (mode === "news" ? "stories" : "posts"));
          const list = feed
            ? await api<Item[]>("me/feed", { url: feed })
            : await api<Item[]>(path + "?" + params);
          next = { items: list ?? [], worth: [], missing: [] };
        } else if (mode === "home")
          next = await api<ResponseData>("discovery/briefing", {
            ...JSON.parse(profile),
            kind,
          });
        else
          next = await api<ResponseData>(
            "discovery/" +
              (mode === "trending" ? "trending" : "search") +
              "?" +
              new URLSearchParams({ q, kind }),
          );
        if (!live) return;
        const s = JSON.stringify(
          [...next.items, ...next.worth].map((x) => [
            x.id,
            x.title,
            x.description,
          ]),
        );
        if (!signature) set(next);
        else if (signature !== s) offer(next);
        signature = s;
        fail(false);
      } catch {
        if (live) fail(true);
      }
    }
    void load();
    if (new URLSearchParams(extra).get("live") === "1")
      return () => {
        live = false;
      };
    const timer = window.setInterval(
      () => {
        if (!document.hidden) void load();
      },
      5 * 60 * 1000,
    );
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [mode, q, profile, kind, filter, feed, extra, retry]);
  function place(item: Item) {
    return String(
      item.details?.country || item.details?.region || item.location || "",
    );
  }
  const places = [
    ...new Set((data?.items ?? []).map(place).filter(Boolean)),
  ].sort();
  const visible = (i: Item) =>
    matchesItem(i, query) &&
    (!kind || i.kind === kind) &&
    (!area || place(i) === area) &&
    (!keyword ||
      [i.title, i.source, ...(i.topics ?? [])]
        .join(" ")
        .toLowerCase()
        .includes(keyword.toLowerCase())) &&
    (status === "all" || (status === "read") === reader.read.includes(i.id)) &&
    (mode === "saved" ||
      !reader.profile.muted.some((m) =>
        [i.title, i.source, i.description]
          .join(" ")
          .toLowerCase()
          .includes(m.toLowerCase()),
      ));
  const items = (mode === "saved" ? reader.saved : (data?.items ?? [])).filter(
    visible,
  );
  const worth = (data?.worth ?? []).filter(visible);
  if (sort !== "default")
    items.sort(
      (a, b) =>
        (+new Date(a.published) - +new Date(b.published)) *
        (sort === "oldest" ? 1 : -1),
    );
  function markPage() {
    const ids = new Set(items.slice(0, limit).map((i) => i.id));
    props.update({
      ...reader,
      read:
        status === "read"
          ? reader.read.filter((id) => !ids.has(id))
          : [...new Set([...reader.read, ...ids])].slice(-3000),
    });
  }
  return (
    <>
      <div className="options" hidden={!props.more}>
        {mode === "trending" && (
          <div className="filters" style={{ marginTop: 16 }}>
            <input
              type="search"
              placeholder="Filter by topic"
              aria-label="Trending topic"
              value={keyword}
              onChange={(e) => topic(e.target.value)}
            />
            <select
              aria-label="Source region or job location"
              value={area}
              onChange={(e) => region(e.target.value)}
            >
              <option value="">All source regions and locations</option>
              {places.map((v) => (
                <option key={v} value={v}>
                  {v === "id" ? "Indonesia" : v}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="row listbar">
          <span>
            {items.length} {items.length === 1 ? "item" : "items"}
          </span>
          <select
            aria-label="Reading status"
            value={status}
            onChange={(e) => only(e.target.value)}
          >
            <option value="all">All items</option>
            <option value="read">Read</option>
            <option value="unread">Unread</option>
          </select>
          <select
            aria-label="Sort"
            value={sort}
            onChange={(e) => order(e.target.value)}
          >
            <option value="default">Default order</option>
            <option value="newest">Newest</option>
            <option value="oldest">Oldest</option>
          </select>
          <button disabled={!items.length} onClick={markPage}>
            Mark visible {status === "read" ? "unread" : "read"}
          </button>
          <label>
            <input
              type="checkbox"
              checked={!!reader.autoRead}
              onChange={(e) =>
                props.update({ ...reader, autoRead: e.target.checked })
              }
            />{" "}
            Read on scroll
          </label>
        </div>
      </div>
      {error && (
        <button className="note" onClick={() => again(retry + 1)}>
          Couldn’t refresh. Retry
        </button>
      )}
      {pending && (
        <button
          className="note"
          onClick={() => {
            set(pending);
            offer(undefined);
          }}
        >
          New updates available ↓
        </button>
      )}
      {!!data?.missing.length && (
        <p className="note">
          Unavailable right now — {data.missing.join(", ")}
        </p>
      )}
      {items.slice(0, limit).map((item) => (
        <Card key={item.id} item={item} props={props} />
      ))}
      {items.length > limit && (
        <button className="note" onClick={() => more(limit + 25)}>
          Show more
        </button>
      )}
      {!items.length && !worth.length && !error && (
        <p className="empty">
          {!data && mode !== "saved"
            ? "Gathering stories…"
            : query
              ? "No matching items."
              : mode === "saved"
                ? "Saved items will appear here."
                : mode === "trending"
                  ? "No measured trends yet. Check back after more observations."
                  : "No matches yet. Try another topic or filter."}
        </p>
      )}
      {!!worth.length && (
        <>
          <h2>Worth knowing</h2>
          {worth.map((item) => (
            <Card key={item.id} item={item} props={props} />
          ))}
        </>
      )}
    </>
  );
}
export default function Stream(props: Props) {
  const { mode, reader: r, update } = props;
  const [query, search] = useState(props.q);
  const [submitted, submit] = useState(props.q);
  const [kind, choose] = useState(""),
    [filter, change] = useState(""),
    [feed, setFeed] = useState("");
  const [extra, refine] = useState("");
  const [sources, load] = useState<Record<string, string>[]>([]);
  useEffect(() => {
    if (mode === "news")
      void api<Record<string, string>[]>("news/sources")
        .then(load)
        .catch(() => load([]));
  }, [mode]);
  const options =
    mode === "news"
      ? ["news", "blogs", "environment"]
      : mode === "social"
        ? ["global", "id"]
        : ["news", "social", "jobs", "books"];
  const pick = (v: string) => {
    setFeed("");
    if (mode === "news" || mode === "social") change(v);
    else choose(v);
  };
  return (
    <section className="stream">
      {!["news", "social"].includes(mode) && (
        <form
          className="reader-search"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            props.onSearch(query);
            if (mode === "explore") submit(query.trim());
          }}
        >
          <Search size={19} />
          <input
            type="search"
            value={query}
            maxLength={120}
            onChange={(e) => {
              search(e.target.value);
              if (!e.target.value) submit("");
            }}
            aria-label="Search reader"
            placeholder={
              mode === "saved"
                ? "Search saved items"
                : mode === "trending"
                  ? "Search trending"
                  : "Search Aster"
            }
          />
        </form>
      )}
      <div className="tabs">
        {["", ...options].map((x) => (
          <button
            key={x}
            aria-pressed={!feed && (kind || filter) === x}
            onClick={() => pick(x)}
          >
            {x === "id" ? "Indonesia" : x || "All"}
          </button>
        ))}
      </div>
      {(mode === "news" || mode === "social") && (
        <details className="subscriptions">
          <summary>Search and filters</summary>
          <form
            className="filters"
            onSubmit={(e) => {
              e.preventDefault();
              const params = new URLSearchParams();
              new FormData(e.currentTarget).forEach((v, k) => {
                if (String(v).trim()) params.set(k, String(v).trim());
              });
              if (params.has("live")) params.set("view", "posts");
              const term = params.get("q");
              if (term)
                update({ ...r, searches: [term, ...r.searches].slice(0, 50) });
              setFeed("");
              refine(params.toString());
            }}
          >
            <input name="q" placeholder="Keywords" maxLength={120} />
            <select name="view" aria-label="View">
              {(mode === "news"
                ? ["stories", "articles"]
                : ["posts", "topics"]
              ).map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
            {mode === "news" &&
              ["source", "country", "section"].map((k) => (
                <select key={k} name={k} aria-label={k}>
                  <option value="">
                    Any {k === "country" ? "outlet country" : k}
                  </option>
                  {[
                    ...new Set(
                      sources
                        .map((s) => s[k === "source" ? "name" : k])
                        .filter(Boolean),
                    ),
                  ]
                    .sort()
                    .map((value) => (
                      <option key={value}>{value}</option>
                    ))}
                </select>
              ))}
            {mode === "social" && (
              <label>
                <input type="checkbox" name="live" value="1" /> Search Bluesky
                directly
              </label>
            )}
            <input name="topic" placeholder="Exact topic" />
            <button className="primary">Apply</button>
            <button type="reset" onClick={() => refine("")}>
              Clear
            </button>
            {mode === "news" && (
              <a
                href={
                  "/api/v1/news/rss?" +
                  extra +
                  "&lane=" +
                  encodeURIComponent(filter)
                }
              >
                RSS ↗
              </a>
            )}
          </form>
        </details>
      )}
      {mode === "news" && props.signedIn && (
        <details className="subscriptions">
          <summary>My RSS feeds</summary>
          <form
            className="line"
            onSubmit={(e) => {
              e.preventDefault();
              const url = String(new FormData(e.currentTarget).get("feed"));
              if (!url.startsWith("https://")) return;
              const label = String(
                new FormData(e.currentTarget).get("label") ?? "",
              ).trim();
              update({
                ...r,
                feeds: [...new Set([...r.feeds, url])],
                feedLabels: { ...r.feedLabels, [url]: label },
              });
              setFeed(url);
              e.currentTarget.reset();
            }}
          >
            <input type="url" name="feed" placeholder="https://…" />
            <input name="label" placeholder="Name (optional)" maxLength={60} />
            <button>Follow</button>
          </form>
          {r.feeds.map((f) => (
            <div className="row" key={f}>
              <button onClick={() => setFeed(f)}>
                {r.feedLabels?.[f] || f}
              </button>
              <button
                onClick={() => {
                  setFeed("");
                  const labels = { ...r.feedLabels };
                  delete labels[f];
                  update({
                    ...r,
                    feeds: toggle(r.feeds, f),
                    feedLabels: labels,
                  });
                }}
              >
                Remove
              </button>
            </div>
          ))}
        </details>
      )}
      <List
        key={JSON.stringify([kind, filter, feed, submitted, r.profile, extra])}
        query={mode === "explore" && submitted === query.trim() ? "" : query}
        extra={extra}
        props={{ ...props, q: submitted }}
        kind={kind}
        filter={filter}
        feed={feed}
      />
    </section>
  );
}
