import { useEffect, useState } from "react";
import { Link, NavLink } from "react-router-dom";
import { Moon, SlidersHorizontal, Sun } from "lucide-react";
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
  settings: () => void;
  warn: (m: string) => void;
  special: boolean;
};
export default function ReaderHeader({
  session,
  saved,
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
          <Link className="wordmark" to="/">
            <img src="/assets/favicon.svg" width="25" height="25" alt="" />
            Aster
          </Link>
          <div className="account">
            {session.signedIn ? (
              <button
                title={"Sign out · " + session.name}
                onClick={async () => {
                  try {
                    await api("auth/logout", {});
                    location.reload();
                  } catch {
                    warn("Sign out failed. Reload and try again.");
                  }
                }}
              >
                Sign out
              </button>
            ) : session.enabled ? (
              <a title="Sign in with Google" href="/api/v1/auth/google">
                Sign in
              </a>
            ) : (
              <span>{session.demo ? "Demo" : "Guest"}</span>
            )}
          </div>
          <button
            className="icon"
            onClick={settings}
            aria-label="Personalize your feed"
            title="Personalize your feed"
          >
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
                window.scrollTo(0, 0);
              }}
            >
              {label}
              {href === "/saved" && saved > 0 && <small>{saved}</small>}
            </NavLink>
          ))}
        </nav>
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
