import { useState, useEffect, useRef } from "react";
import { Check, X } from "lucide-react";
import { toggle } from "../reader";
import type { Profile } from "../types";
const topics = [
  "Technology",
  "Go",
  "Finance",
  "Climate",
  "Transportation",
  "Psychology",
  "Engineering",
  "History",
];
export default function Preferences({
  profile,
  close,
  apply,
  first,
}: {
  profile: Profile;
  close: () => void;
  apply: (p: Profile) => void;
  first: boolean;
}) {
  const [p, set] = useState(profile);
  const [custom, change] = useState("");
  const [mute, setMute] = useState("");
  const modal = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = modal.current;
    node?.showModal();
    return () => node?.close();
  }, []);
  return (
    <dialog
      aria-label="Preferences"
      ref={modal}
      onCancel={close}
      className="veil"
    >
      <section className="setup">
        <div className="row">
          <span className="eyebrow">
            {first ? "Welcome to Aster" : "Preferences"}
          </span>
          <button aria-label="Close" onClick={close}>
            <X size={18} />
          </button>
        </div>
        <h2>What matters to you?</h2>
        <p>
          Choose as much or as little as you like. You can edit this anytime.
        </p>
        {(["goals", "interests"] as const).map((field) => (
          <div key={field}>
            <h3>
              {field === "goals"
                ? "01   Current goals"
                : "02   Topics you follow"}
            </h3>
            <div className="chips">
              {(field === "goals"
                ? ["Find work", "Learn", "Stay informed", "Follow markets"]
                : [...new Set([...topics, ...p.interests])]
              ).map((x) => (
                <button
                  key={x}
                  aria-pressed={p[field].includes(x)}
                  onClick={() => set({ ...p, [field]: toggle(p[field], x) })}
                >
                  {p[field].includes(x) && <Check size={13} />}
                  {x}
                </button>
              ))}
            </div>
          </div>
        ))}
        <form
          className="line"
          onSubmit={(e) => {
            e.preventDefault();
            if (custom.trim())
              set({
                ...p,
                interests: [...new Set([...p.interests, custom.trim()])],
              });
            change("");
          }}
        >
          <input
            maxLength={80}
            placeholder="Add a topic, company or role"
            value={custom}
            onChange={(e) => change(e.target.value)}
          />
          <button>Add</button>
        </form>
        <h3>03 Location</h3>
        <input
          value={p.location}
          maxLength={80}
          onChange={(e) => set({ ...p, location: e.target.value })}
          placeholder="City or region (optional)"
        />
        {!first && (
          <>
            <h3>Muted sources and words</h3>
            <div className="chips">
              {p.muted.map((x) => (
                <button
                  key={x}
                  onClick={() => set({ ...p, muted: toggle(p.muted, x) })}
                >
                  {x} ×
                </button>
              ))}
            </div>
            <form
              className="line"
              onSubmit={(e) => {
                e.preventDefault();
                if (mute.trim())
                  set({ ...p, muted: [...new Set([...p.muted, mute.trim()])] });
                setMute("");
              }}
            >
              <input
                placeholder="Keyword or source"
                value={mute}
                onChange={(e) => setMute(e.target.value)}
              />
              <button>Mute</button>
            </form>
          </>
        )}
        <div className="row foot">
          <button onClick={close}>{first ? "Skip for now" : "Cancel"}</button>
          <button
            className="primary"
            onClick={() =>
              apply({
                ...p,
                location: p.location.trim(),
                interests: custom.trim()
                  ? [...new Set([...p.interests, custom.trim()])]
                  : p.interests,
              })
            }
          >
            {first ? "See my briefing" : "Save preferences"}
          </button>
        </div>
      </section>
    </dialog>
  );
}
