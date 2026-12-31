export interface Item {
  id: string;
  kind: "news" | "social" | "jobs" | "books";
  title: string;
  source: string;
  url: string;
  description: string;
  topics: string[] | null;
  location?: string;
  published: string;
  score?: number;
  reason?: string;
  details?: Record<string, unknown>;
}
export interface Profile {
  goals: string[];
  interests: string[];
  location: string;
  muted: string[];
}
export interface Reader {
  autoRead?: boolean;
  profile: Profile;
  saved: Item[];
  read: string[];
  feeds: string[];
  feedLabels?: Record<string, string>;
  dismissed: string[];
  searches: string[];
}
