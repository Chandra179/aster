import { useState } from "react";
import { createRoot } from "react-dom/client";
import {
  BrowserRouter,
  Link,
  useLocation,
  useNavigate,
} from "react-router-dom";
import { Check, X } from "lucide-react";
import ReaderHeader from "./app/ReaderHeader";
import { loadReader } from "./api";
import { mergeGuest, save, suggestions } from "./reader";
import type { Reader, Item } from "./types";
import Preferences from "./app/Preferences";
import Stream from "./app/Stream";
import Jobs from "./features/jobs";
import Books from "./features/books";
import "./styles.css";
export default function App({
  store,
}: {
  store: Awaited<ReturnType<typeof loadReader>>;
}) {
  const { session, initial, newUser, persist } = store;
  const [r, set] = useState(initial),
    [first, welcome] = useState(newUser),
    [edit, settings] = useState(newUser),
    [message, warn] = useState("");
  const [guest, offerGuest] = useState(store.guest);
  const loc = useLocation(),
    navigate = useNavigate();
  const mode = loc.pathname.slice(1) || "home";
  const q = new URLSearchParams(loc.search).get("q") ?? "";
  function update(next: Reader) {
    set(next);
    try {
      void persist(next).catch((e) => warn(e.message));
    } catch {
      warn("Storage full. Changes are only in memory.");
    }
  }
  function rememberSearch(value: string) {
    const term = value.trim().slice(0, 100);
    if (term) update({ ...r, searches: [term, ...r.searches].slice(0, 50) });
  }
  const onSave = (item: Item) => update({ ...r, saved: save(r.saved, item) });
  function close() {
    if (first) update(r);
    welcome(false);
    settings(false);
  }
  const proposed = suggestions(r);
  const special = ["news", "social", "jobs", "books"].includes(mode);
  return (
    <div className="shell">
      <ReaderHeader
        session={session}
        saved={r.saved.length}
        settings={() => settings(true)}
        warn={warn}
        special={special}
      />
      <main className={special ? "width specialist" : "width"}>
        {guest && (
          <div className="note">
            <p>
              Bring this browser’s guest preferences, saves and read history
              into {session.name}’s account? This clears the guest profile on
              this device, including its searches.
            </p>
            <div className="chips">
              <button
                onClick={async () => {
                  const combined = mergeGuest(r, guest);
                  offerGuest(null);
                  set(combined);
                  try {
                    await persist(combined);
                    store.clearGuest();
                  } catch {
                    warn(
                      "Could not finish the import. Your guest data is still on this device.",
                    );
                  }
                }}
              >
                Move guest data
              </button>
              <button onClick={() => offerGuest(null)}>Keep separate</button>
            </div>
          </div>
        )}
        {message && (
          <div className="note" role="alert">
            {message}
          </div>
        )}
        {mode === "explore" && (
          <nav className="browse" aria-label="Category tools">
            <span>Browse</span>
            {["News", "Social", "Jobs", "Books"].map((label) => (
              <Link key={label} to={"/" + label.toLowerCase()}>
                {label} ↗
              </Link>
            ))}
          </nav>
        )}
        {mode === "home" && proposed.length > 0 && (
          <details className="suggest">
            <summary>Suggested topics ({proposed.length})</summary>
            <p>Based on repeated searches and saves.</p>
            {proposed.map((x) => (
              <div key={x} className="row">
                {x}
                <button
                  aria-label={"Follow " + x}
                  onClick={() =>
                    update({
                      ...r,
                      profile: {
                        ...r.profile,
                        interests: [...r.profile.interests, x],
                      },
                    })
                  }
                >
                  <Check size={18} />
                </button>
                <button
                  aria-label={"Dismiss " + x}
                  onClick={() =>
                    update({ ...r, dismissed: [...r.dismissed, x] })
                  }
                >
                  <X size={18} />
                </button>
              </div>
            ))}
          </details>
        )}
        {mode === "jobs" ? (
          <Jobs saved={r.saved} onSave={onSave} onSearch={rememberSearch} />
        ) : mode === "books" ? (
          <Books saved={r.saved} onSave={onSave} onSearch={rememberSearch} />
        ) : (
          <Stream
            key={mode + q}
            onSearch={rememberSearch}
            settings={() => settings(true)}
            mode={mode}
            q={q}
            reader={r}
            update={update}
            onSave={onSave}
            signedIn={session.signedIn}
          />
        )}
        {session.demo && <footer>Sample data</footer>}
      </main>
      {edit && (
        <Preferences
          profile={r.profile}
          close={close}
          first={first}
          apply={(profile) => {
            update({ ...r, profile });
            welcome(false);
            settings(false);
            if (first) navigate("/");
          }}
        />
      )}
    </div>
  );
}
const root = createRoot(document.getElementById("root")!);
loadReader()
  .then((store) =>
    root.render(
      <BrowserRouter>
        <App store={store} />
      </BrowserRouter>,
    ),
  )
  .catch(() =>
    root.render(
      <div className="empty">
        Couldn’t open Aster.{" "}
        <button onClick={() => location.reload()}>Try again</button>
      </div>,
    ),
  );
