import { useEffect, useState, type FormEvent } from "react";
import {
  Bookmark,
  Check,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Search,
  SlidersHorizontal,
} from "lucide-react";
import type { Item } from "../../types";
import type { AccessOption, SearchResponse, SearchResult } from "./types";
import "./books.css";

type Props = {
  onSearch?: (term: string) => void;
  saved: Item[];
  onSave: (book: Item) => void;
};
type Catalog = { id: string; name: string };
const endpoint = "/api/v1/books";

function external(url?: string) {
  if (!url || !URL.canParse(url)) return;
  const parsed = new URL(url);
  return ["https:", "http:"].includes(parsed.protocol) &&
    !parsed.username &&
    !parsed.password
    ? parsed.href
    : undefined;
}

function BookCard({ result, saved, onSave }: Props & { result: SearchResult }) {
  const { key, book, sources } = result;
  const [options, setOptions] = useState<AccessOption[]>();
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState(false);
  const [noImage, setNoImage] = useState(false);
  const marked = saved.some((item) => item.id === key);
  const byline = book.authors?.join(", ");
  const cover = external(book.cover_url);
  const link =
    external(book.url) ||
    external(book.source.url) ||
    sources.map((s) => external(s.url)).find(Boolean);
  const name =
    book.source.provider === "demo"
      ? "Sample library"
      : book.source.provider.replaceAll("_", " ");
  const formats = [...(book.access_options ?? []), ...(options ?? [])];
  const snapshot: Item = {
    id: key,
    kind: "books",
    source: name,
    url: link ?? "",
    title: book.title,
    published:
      book.year && book.year > 0
        ? String(book.year).padStart(4, "0") + "-01-01T00:00:00Z"
        : "0001-01-01T00:00:00Z",
    topics: book.subjects ?? book.genres ?? [],
    description: [byline, book.description].filter(Boolean).join(" · "),
    details: {
      ...book,
      sources,
      access_options: formats,
      coverage: Object.fromEntries(
        sources
          .filter((s) => external(s.url))
          .map((s) => [s.provider.replaceAll("_", " "), s.url]),
      ),
    },
  };
  async function lookup() {
    setSearching(true);
    setError(false);
    try {
      const response = await fetch(endpoint + "/access-options", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: book.title,
          authors: book.authors?.slice(0, 10),
          isbns: book.isbns?.slice(0, 20),
        }),
      });
      if (!response.ok) throw new Error();
      setOptions((await response.json()).options);
    } catch {
      setError(true);
    } finally {
      setSearching(false);
    }
  }
  return (
    <article>
      <div className="bk-card">
        {cover && !noImage ? (
          <img
            src={cover}
            alt=""
            referrerPolicy="no-referrer"
            loading="lazy"
            onError={() => setNoImage(true)}
          />
        ) : (
          <div className="bk-cover" aria-hidden>
            {book.title.split(/\s+/).slice(0, 4).join(" ")}
          </div>
        )}
        <div>
          <small>
            {[name, book.year, book.languages?.join(" · ")]
              .filter(Boolean)
              .join(" · ")}
          </small>
          <h3>
            {link ? (
              <a href={link} target="_blank" rel="noreferrer">
                {book.title}
              </a>
            ) : (
              book.title
            )}
          </h3>
          <p>{byline}</p>
        </div>
        <button
          type="button"
          aria-pressed={marked}
          aria-label={(marked ? "Unsave " : "Save ") + book.title}
          onClick={() => onSave(snapshot)}
        >
          <Bookmark size={17} fill={marked ? "currentColor" : "none"} />
        </button>
      </div>
      {book.description && <p className="bk-summary">{book.description}</p>}
      <details>
        <summary>Sources &amp; access</summary>
        {book.year_kind === "gutenberg_release_year" && (
          <p>Year refers to the Gutenberg release.</p>
        )}
        {book.isbns?.length ? <p>ISBN {book.isbns.join(", ")}</p> : null}

        {sources.map((source) => (
          <p key={source.provider + source.id}>
            <a
              href={external(source.url) || link}
              target="_blank"
              rel="noreferrer"
            >
              {source.provider.replaceAll("_", " ")} <ExternalLink size={13} />
            </a>
            {source.license &&
              (external(source.license) ? (
                <>
                  {" "}
                  ·{" "}
                  <a href={source.license} target="_blank" rel="noreferrer">
                    License
                  </a>
                </>
              ) : (
                " · " + source.license
              ))}
            {source.popularity &&
              " · " +
                source.popularity.value.toLocaleString() +
                " " +
                source.popularity.metric}
            {source.rating &&
              " · " + source.rating.value + "/" + source.rating.scale}
          </p>
        ))}
        {formats.map(
          (option, i) =>
            external(option.url) && (
              <p key={i}>
                <a href={option.url} target="_blank" rel="noreferrer">
                  {option.provider} · {option.format.toUpperCase()}
                </a>{" "}
                {option.rights_status?.replaceAll("_", " ")}
              </p>
            ),
        )}
        {book.access_urls
          ?.filter(
            (url) => external(url) && !formats.some((o) => o.url === url),
          )
          .map((url) => (
            <p key={url}>
              <a href={url} target="_blank" rel="noreferrer">
                Read online · {new URL(url).pathname.split("/").pop()}
              </a>
            </p>
          ))}
        {book.source.provider !== "demo" &&
          !options &&
          book.title.length <= 100 && (
            <button type="button" onClick={lookup} disabled={searching}>
              {searching ? "Checking formats…" : "Check more formats"}
            </button>
          )}
        {error && <p role="alert">Format lookup unavailable.</p>}
        {options?.length === 0 && <p>No additional formats found.</p>}
      </details>
    </article>
  );
}

function Results({
  query,
  page,
  turn,
  ...props
}: Props & { query: string; page: number; turn: (n: number) => void }) {
  const [data, setData] = useState<SearchResponse>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    const stream = new EventSource(
      endpoint + "/search/stream?limit=24&page=" + page + "&" + query,
    );
    function stop(message = "") {
      stream.close();
      setError(message);
      setLoading(false);
    }
    stream.addEventListener("update", (e) => setData(JSON.parse(e.data)));
    stream.addEventListener("complete", (e) => {
      setData(JSON.parse(e.data));
      stop();
    });
    stream.addEventListener("failure", (e) => stop(JSON.parse(e.data).error));
    stream.onerror = () =>
      stop("Search unavailable. Check filters or try again.");
    return () => stream.close();
  }, [query, page]);
  return (
    <>
      <div className="bk-status" role="status">
        {loading && <span>Searching catalogs…</span>}
        {data?.providers.map((p) => (
          <span key={p.provider} title={p.reason}>
            {p.status === "ok" && <Check size={13} />}{" "}
            {p.provider.replaceAll("_", " ")} ·{" "}
            {p.status === "ok" ? p.count : p.status}
          </span>
        ))}
      </div>
      {error && <p role="alert">{error}</p>}
      {!loading && !error && !data?.results.length && (
        <p>No matches. Try fewer filters or another topic.</p>
      )}
      <div className="bk-list">
        {data?.results.map((result) => (
          <BookCard key={result.key} result={result} {...props} />
        ))}
      </div>
      {(page > 1 || data?.has_more) && (
        <div className="bk-pages">
          <button
            disabled={page <= 1 || loading}
            onClick={() => turn(page - 1)}
          >
            <ChevronLeft size={16} /> Previous
          </button>
          Page {page}
          <button
            disabled={!data?.has_more || page >= 20 || loading}
            onClick={() => turn(page + 1)}
          >
            Next <ChevronRight size={16} />
          </button>
        </div>
      )}
    </>
  );
}

export default function Books(props: Props) {
  const [providers, setProviders] = useState<Catalog[]>([]);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const [message, setMessage] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    fetch(endpoint + "/providers", { signal: controller.signal })
      .then((r) => r.json())
      .then((data) => setProviders(data.providers ?? []))
      .catch(() => {
        if (!controller.signal.aborted)
          setMessage("Catalog filters unavailable.");
      });
    return () => controller.abort();
  }, []);
  function search(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fields = new FormData(e.currentTarget);
    const params = new URLSearchParams();
    const topics = String(fields.get("q"))
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (topics.length > 8 || topics.some((t) => t.length > 100))
      return setMessage("Use up to eight topics of 100 characters each.");
    if (
      fields.get("min_year") &&
      fields.get("max_year") &&
      Number(fields.get("min_year")) > Number(fields.get("max_year"))
    )
      return setMessage("Check the year range.");
    props.onSearch?.(topics.join(", "));
    topics.forEach((t) => params.append("topic", t));
    fields.forEach((value, key) => {
      if (key !== "q" && value) params.append(key, String(value));
    });
    setQuery(params.toString());
    setPage(1);
    setAttempt((a) => a + 1);
    setMessage("");
  }
  function reset() {
    setQuery("");
    setPage(1);
    setMessage("");
    setAttempt((a) => a + 1);
  }
  function turn(n: number) {
    setPage(n);
    document.getElementById("bk-search")?.scrollIntoView({ block: "start" });
  }
  return (
    <section className="bk-browser">
      <form id="bk-search" onSubmit={search} onReset={reset}>
        <div className="bk-row">
          <input
            aria-label="Titles, authors or topics"
            type="search"
            name="q"
            placeholder="Titles, authors or topics, separated by commas"
          />
          <button type="submit">
            <Search size={16} /> Search
          </button>
        </div>
        <details>
          <summary>
            <SlidersHorizontal size={14} /> Filters
          </summary>
          <p>
            Start with non-fiction or enter a genre or topic. Select any
            catalogs to narrow the search.
          </p>
          <div className="bk-fields">
            <label>
              Genre
              <input name="genre" maxLength={100} placeholder="e.g. history" />
            </label>
            <label>
              Language
              <input name="language" maxLength={12} placeholder="e.g. en" />
            </label>
            <label>
              From year
              <input name="min_year" type="number" min="-3000" max="3000" />
            </label>
            <label>
              To year
              <input name="max_year" type="number" min="-3000" max="3000" />
            </label>
            <label>
              Min. rating
              <input
                name="min_rating"
                type="number"
                min="0"
                max="5"
                step=".1"
              />
            </label>
            <label>
              Min. downloads
              <input name="min_popularity" type="number" min="0" />
            </label>
          </div>
          <div className="bk-sources">
            {providers.map((p) => (
              <label key={p.id}>
                <input type="checkbox" name="provider" value={p.id} /> {p.name}
              </label>
            ))}
            <button type="reset">Reset search</button>
          </div>
        </details>
        {message && <div role="alert">{message}</div>}
      </form>
      <Results
        key={attempt + "-" + page}
        query={query}
        page={page}
        turn={turn}
        {...props}
      />
    </section>
  );
}
