import { useEffect, useState } from "react";
import { Link, NavLink } from "react-router-dom";
import { Ellipsis, Moon, SlidersHorizontal, Sun } from "lucide-react";
import { api, type Session } from "../api";

const destinations = [
  ["/", "For you"],
  ["/trending", "Trending"],
  ["/explore", "Explore"],
  ["/saved", "Saved"],
];
type Props = {
  session: Session;
  saved: number;
  more: boolean;
  setMore: (v: boolean) => void;
  settings: () => void;
  warn: (m: string) => void;
  special: boolean;
};
export default function ReaderHeader({
  session,
  saved,
  more,
  setMore,
  settings,
  warn,
  special,
}: Props) {
  const [dark, theme] = useState(() =>
    document.documentElement.classList.contains("dark"),
  );
  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);
  function change() {
    localStorage.setItem("aster.theme", dark ? "light" : "dark");
    theme(!dark);
  }
  return (
    <>
      <header className="mast">
        <div className="width row">
          <Link className="wordmark" to="/" onClick={() => setMore(false)}>
            <img src="/assets/favicon.svg" width="25" height="25" alt="" />
            Aster
          </Link>
          <button className="icon" onClick={settings} aria-label="Preferences">
            <SlidersHorizontal size={19} />
          </button>
          <button
            className="icon"
            onClick={change}
            aria-label={dark ? "Switch to light mode" : "Switch to dark mode"}
          >
            {dark ? <Sun size={19} /> : <Moon size={19} />}
          </button>
        </div>
      </header>
      <div className="width">
        <nav className="views" aria-label="Reader">
          {destinations.map(([href, label]) => (
            <NavLink
              key={href}
              to={href}
              onClick={() => {
                setMore(false);
                window.scrollTo(0, 0);
              }}
            >
              {label}
              {href === "/saved" && saved > 0 && <small>{saved}</small>}
            </NavLink>
          ))}
          <button
            className="icon"
            aria-label="More options"
            aria-expanded={more}
            aria-controls="reader-menu"
            onClick={() => setMore(!more)}
          >
            <Ellipsis size={22} />
          </button>
        </nav>
        <div id="reader-menu" hidden={!more}>
          <div className="menurow">
            <strong>Browse</strong>
            {["news", "social", "jobs", "books"].map((x) => (
              <Link key={x} to={"/" + x} onClick={() => setMore(false)}>
                {x}
              </Link>
            ))}
          </div>
          <div className="menurow">
            <button onClick={settings}>Preferences</button>
            {session.signedIn ? (
              <button
                onClick={async () => {
                  try {
                    await api("auth/logout", {});
                    location.reload();
                  } catch {
                    warn("Sign out failed. Reload and try again.");
                  }
                }}
              >
                Sign out · {session.name}
              </button>
            ) : session.enabled ? (
              <a href="/api/v1/auth/google">Sign in with Google</a>
            ) : (
              <span>
                {session.demo ? "Demo · Sample data" : "Guest · On this device"}
              </span>
            )}
          </div>
        </div>
        {special && (
          <div className="row subnav">
            <Link to="/explore">← Explore</Link>
            <span>{location.pathname.slice(1)}</span>
          </div>
        )}
      </div>
    </>
  );
}
