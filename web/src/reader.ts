import type { Item, Reader } from "./types.ts";
export function fresh(): Reader {
  return {
    profile: { goals: [], interests: [], location: "", muted: [] },
    saved: [],
    read: [],
    feeds: [],
    dismissed: [],
    searches: [],
  };
}
export function toggle<T>(list: T[], v: T) {
  return list.includes(v) ? list.filter((x) => x !== v) : [...list, v];
}
export function save(list: Item[], item: Item) {
  return list.some((s) => s.id === item.id)
    ? list.filter((s) => s.id !== item.id)
    : [
        {
          ...structuredClone(item),
          published: item.published || "0001-01-01T00:00:00Z",
        },
        ...list,
      ];
}
export function suggestions(r: Reader) {
  const counts = new Map<string, number>();
  for (const value of [
    ...r.searches,
    ...r.saved.flatMap((s) => s.topics ?? []),
  ]) {
    const key = value.trim().toLowerCase();
    if (
      !key ||
      ["social", "news", "blogs", "global", "jobs", "books"].includes(key)
    )
      continue;
    counts.set(key, 1 + (counts.get(key) ?? 0));
  }
  const seen = [...r.profile.interests, ...r.profile.muted, ...r.dismissed].map(
    (s) => s.toLowerCase(),
  );
  return [...counts]
    .filter(([k, n]) => n >= 2 && !seen.includes(k))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([k]) => k);
}
export function safeURL(value: string) {
  try {
    const u = new URL(value);
    return ["https:", "http:"].includes(u.protocol) ? u.href : undefined;
  } catch {
    return undefined;
  }
}

// Import only data created by this version of Aster on the current device.
// A cloud snapshot always wins when both libraries contain the same item.
export function mergeGuest(account: Reader, guest: Reader): Reader {
  const ids = new Set(account.saved.map((i) => i.id));
  const unique = (a: string[], b: string[]) => [...new Set([...a, ...b])];
  return {
    ...account,
    profile: {
      goals: unique(account.profile.goals, guest.profile.goals),
      interests: unique(
        account.profile.interests,
        guest.profile.interests,
      ).slice(0, 100),
      muted: unique(account.profile.muted, guest.profile.muted).slice(0, 500),
      location: account.profile.location || guest.profile.location,
    },
    saved: [...account.saved, ...guest.saved.filter((i) => !ids.has(i.id))],
    read: unique(guest.read, account.read).slice(-3000),
  };
}

export function matchesItem(item: Item, q: string) {
  const text = [
    item.title,
    item.description,
    item.source,
    item.kind,
    item.location,
    ...(item.topics ?? []),
  ]
    .join(" ")
    .toLowerCase();
  return q
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}
export function contextLine(item: Item) {
  const job = item.details?.job as
    { workplace_type?: string; salary?: { text?: string } } | undefined;
  if (item.kind === "jobs")
    return [item.location, job?.workplace_type, job?.salary?.text]
      .filter(Boolean)
      .join(" · ");
  if (item.kind === "books") {
    const authors = item.details?.authors;
    return Array.isArray(authors)
      ? authors.join(", ")
      : item.description.split(" · ")[0];
  }
  if (item.kind === "social")
    return String(item.details?.author || item.topics?.[0] || "");
  return (
    item.topics?.find(
      (t) => !["news", "blogs", "environment", "private"].includes(t),
    ) ?? ""
  );
}
