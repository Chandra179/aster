import ChoicePill from "./ChoicePill";
import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { activeFilters, defaults, type Filters } from "./filters";

const groups = [
  [
    "status",
    "Reading status",
    [
      ["all", "All"],
      ["unread", "Unread"],
      ["read", "Read"],
    ],
  ],
  [
    "sort",
    "Sort by",
    [
      ["default", "Default"],
      ["newest", "Newest"],
      ["oldest", "Oldest"],
    ],
  ],
] as const;
const placeName = (value: string) => (value === "id" ? "Indonesia" : value);

export function AppliedFilters({
  value,
  change,
}: {
  value: Filters;
  change: (f: Filters) => void;
}) {
  const keys = activeFilters(value);
  if (!keys.length) return null;
  return (
    <div className="applied" aria-label="Active filters" role="group">
      {keys.map((key) => {
        const label =
          key === "area"
            ? placeName(value.area)
            : key === "keyword"
              ? "Topic · " + value.keyword
              : value[key][0].toUpperCase() + value[key].slice(1);
        return (
          <button
            key={key}
            aria-label={"Remove " + label}
            onClick={() => change({ ...value, [key]: defaults[key] })}
          >
            {label}
            <X size={13} />
          </button>
        );
      })}
      <button className="clear-all" onClick={() => change(defaults)}>
        Clear all
      </button>
    </div>
  );
}

type Props = {
  value: Filters;
  apply: (f: Filters, auto: boolean) => void;
  close: () => void;
  places: string[];
  mode: string;
  autoRead: boolean;
};
export default function AdvancedFilters({
  value,
  apply,
  close,
  places,
  mode,
  autoRead,
}: Props) {
  const [draft, set] = useState(value);
  const [auto, toggle] = useState(autoRead);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = ref.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="veil filter-modal"
      aria-labelledby="filter-title"
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <form
        className="setup"
        onSubmit={(e) => {
          e.preventDefault();
          apply({ ...draft, keyword: draft.keyword.trim() }, auto);
        }}
      >
        <header className="row">
          <h2 id="filter-title">Filters</h2>
          <button
            className="icon"
            type="button"
            onClick={close}
            aria-label="Close filters"
          >
            <X size={19} />
          </button>
        </header>
        <div className="setup-body">
          {groups.map(([field, title, choices]) => (
            <fieldset key={field}>
              <legend>{title}</legend>
              <div className="chips">
                {choices.map(([id, label]) => (
                  <ChoicePill
                    key={id}

                    selected={draft[field] === id}
                    onClick={() => set({ ...draft, [field]: id })}
                  >
                    {id === "default" && mode === "home"
                      ? "Recommended"
                      : label}
                  </ChoicePill>
                ))}
              </div>
            </fieldset>
          ))}
          {(places.length > 0 || draft.area) && (
            <>
              <label htmlFor="filter-place">
                Source region or job location
              </label>
              <select
                id="filter-place"
                value={draft.area}
                onChange={(e) => set({ ...draft, area: e.target.value })}
              >
                <option value="">All locations</option>
                {[...new Set([...places, draft.area])]
                  .filter(Boolean)
                  .map((v) => (
                    <option key={v} value={v}>
                      {placeName(v)}
                    </option>
                  ))}
              </select>
            </>
          )}
          {mode === "trending" && (
            <>
              <label htmlFor="filter-topic">Topic</label>
              <input
                id="filter-topic"
                type="search"
                placeholder="Filter by topic"
                maxLength={80}
                value={draft.keyword}
                onChange={(e) => set({ ...draft, keyword: e.target.value })}
              />
            </>
          )}
          <label className="reading-tools">
            <input
              type="checkbox"
              checked={auto}
              onChange={(e) => toggle(e.target.checked)}
            />{" "}
            Mark as read on scroll
          </label>
        </div>
        <div className="row foot">
          <button type="button" onClick={() => set(defaults)}>
            Reset
          </button>
          <button className="primary">Apply filters</button>
        </div>
      </form>
    </dialog>
  );
}
