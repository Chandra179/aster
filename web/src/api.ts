import { fresh } from "./reader";
import type { Reader } from "./types";
let account = "";
export async function api<T>(
  path: string,
  body?: unknown,
  method = body ? "POST" : "GET",
): Promise<T> {
  const res = await fetch("/api/v1/" + path, {
    method,
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(account ? { "X-Aster-Reader": account } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok)
    throw Error(
      res.status === 409
        ? "Account or saved data changed. Reload before making more changes."
        : "Request failed. Please try again.",
    );
  return res.status === 204 ? (undefined as T) : await res.json();
}
export const key = "aster.v2.guest";
export type Session = {
  demo: boolean;
  enabled: boolean;
  signedIn: boolean;
  name: string;
  reader: string;
};
export async function loadReader() {
  const session = await api<Session>("auth/session");
  account = session.reader;
  const guestKey = session.demo ? key + ".demo" : key;
  const guest = JSON.parse(
    localStorage.getItem(guestKey) ?? "null",
  ) as Reader | null;
  const record = session.signedIn
    ? await api<{ revision: number; state: Reader | null }>("me/reader")
    : {
        revision: 0,
        state: guest,
      };
  let revision = record.revision;
  let queue = Promise.resolve();
  function persist(state: Reader) {
    if (!session.signedIn) {
      localStorage.setItem(guestKey, JSON.stringify(state));
      return Promise.resolve();
    }
    queue = queue
      .catch(() => {})
      .then(async () => {
        revision = (
          await api<{ revision: number }>(
            "me/reader",
            { revision, state },
            "PUT",
          )
        ).revision;
      });
    return queue;
  }
  return {
    session,
    guest: session.signedIn ? guest : null,
    clearGuest: () => localStorage.removeItem(guestKey),
    initial: record.state ?? fresh(),
    newUser: !record.state,
    persist,
  };
}
