import ChoicePill from "./ChoicePill";
import { useState, useEffect, useRef } from "react";
import { MapPin, Plus, X } from "lucide-react";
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
  const add = (list: string[], draft: string) => {
    const value = draft.trim();
    return value && !list.some((x) => x.toLowerCase() === value.toLowerCase())
      ? [...list, value]
      : list;
  };
  return (
    <dialog
      aria-labelledby="feed-title"
      ref={modal}
      onCancel={close}
      className="veil preferences"
    >
      <section className="setup">
        <header className="row">
          <h2 id="feed-title">{first ? "Make Aster yours" : "Personalize"}</h2>
          <button className="icon" aria-label="Close" onClick={close}>
            <X size={19} />
          </button>
        </header>
        <div className="setup-body">
          <fieldset>
            <legend>Focus</legend>
            <div className="chips">
              {["Find work", "Learn", "Stay informed", "Follow markets"].map(
                (goal) => (
                  <ChoicePill
                    key={goal}
                    selected={p.goals.includes(goal)}
                    onClick={() => set({ ...p, goals: toggle(p.goals, goal) })}
                  >
                    {goal}
                  </ChoicePill>
                ),
              )}
            </div>
          </fieldset>
          <fieldset>
            <legend>Interests</legend>
            <div className="chips">
              {[
                ...new Set([...topics, ...profile.interests, ...p.interests]),
              ].map((x) => (
                <ChoicePill
                  key={x}
                  selected={p.interests.includes(x)}
                  onClick={() =>
                    set({ ...p, interests: toggle(p.interests, x) })
                  }
                >
                  {x}
                </ChoicePill>
              ))}
            </div>
            <form
              className="entry"
              onSubmit={(e) => {
                e.preventDefault();
                set({ ...p, interests: add(p.interests, custom) });
                change("");
              }}
            >
              <Plus size={16} />
              <input
                aria-label="Custom topic"
                maxLength={80}
                placeholder="Add a topic, company or role"
                value={custom}
                onChange={(e) => change(e.target.value)}
              />
              <button disabled={!custom.trim()}>Add</button>
            </form>
          </fieldset>
          <label htmlFor="place">
            Location <span>Optional</span>
          </label>
          <p id="place-help">
            Prioritize local jobs and updates that mention this area.
          </p>
          <div className="entry place">
            <MapPin size={17} />
            <input
              id="place"
              aria-describedby="place-help"
              value={p.location}
              maxLength={80}
              onChange={(e) => set({ ...p, location: e.target.value })}
              placeholder="City or region"
            />
          </div>
          {!first && (
            <fieldset className="muted">
              <legend>Muted words and sources</legend>
              <div className="chips">
                {p.muted.map((x) => (
                  <button
                    key={x}
                    aria-label={"Unmute " + x}
                    onClick={() => set({ ...p, muted: toggle(p.muted, x) })}
                  >
                    {x}
                    <X size={13} />
                  </button>
                ))}
              </div>
              <form
                className="entry"
                onSubmit={(e) => {
                  e.preventDefault();
                  set({ ...p, muted: add(p.muted, mute) });
                  setMute("");
                }}
              >
                <Plus size={16} />
                <input
                  aria-label="Mute keyword or source"
                  maxLength={80}
                  placeholder="Add a keyword or source"
                  value={mute}
                  onChange={(e) => setMute(e.target.value)}
                />
                <button disabled={!mute.trim()}>Mute</button>
              </form>
            </fieldset>
          )}
        </div>
        <div className="row foot">
          <button onClick={close}>{first ? "Skip for now" : "Cancel"}</button>
          <button
            className="primary"
            onClick={() =>
              apply({
                ...p,
                location: p.location.trim(),
                interests: add(p.interests, custom),
                muted: add(p.muted, mute),
              })
            }
          >
            {first ? "See my briefing" : "Save changes"}
          </button>
        </div>
      </section>
    </dialog>
  );
}
