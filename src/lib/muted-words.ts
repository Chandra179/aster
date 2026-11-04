// Words the visitor muted (a Tech post whose title or summary contains one is left out) or follows (such a post is marked and has
// a chip of its own). They are kept in the same set as the muted blogs (and so are saved, synced and cleared with them), each as
// `word:<text>` or `follow:<text>` so that it can never be a blog's name.
export type WordKind = 'word' | 'follow';
export const WORD_PREFIX = 'word:';
export const FOLLOW_PREFIX = 'follow:';
const PREFIX: Record<WordKind, string> = { word: WORD_PREFIX, follow: FOLLOW_PREFIX };

// A followed blog is kept in the same set as `fblog:<name>`, for the same reason: it syncs with no new table and can never be a blog's name.
export const FOLLOW_BLOG_PREFIX = 'fblog:';
// The most blogs a visitor may follow. With the words and the muted blogs they share the 200 entries the server keeps.
export const MAX_FOLLOWED_BLOGS = 30;

// Whether a name in the set is a word or a followed blog entry and not a blog's own name (a blog with such a name cannot be muted).
export const isWordKey = (name: string): boolean => name.startsWith(WORD_PREFIX) || name.startsWith(FOLLOW_PREFIX) || name.startsWith(FOLLOW_BLOG_PREFIX);
export const MAX_WORD_LENGTH = 40;
// The most words a visitor may keep, muted and followed together. They share the 200 entries the server keeps with the muted
// blogs, so the words stop well short of it.
export const MAX_WORDS = 50;

interface FoundIn {
  title: string;
  summary: string;
}

// What the visitor typed, made comparable: trimmed, lower case, inner spaces collapsed. Empty or too long gives null.
export function normalizeWord(raw: string): string | null {
  const word = raw.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  return word && word.length <= MAX_WORD_LENGTH ? word : null;
}

export const wordKey = (word: string, kind: WordKind = 'word'): string => PREFIX[kind] + word;

// The words of one kind in a muted set, in the order they were added.
export function mutedWords(muted: ReadonlySet<string>, kind: WordKind = 'word'): string[] {
  return [...muted].filter((n) => n.startsWith(PREFIX[kind])).map((n) => n.slice(PREFIX[kind].length));
}

// The set with the word added (or removed, when `on` is false). The input is left alone. Returns null for a word that cannot be used.
export function setWordMuted(muted: ReadonlySet<string>, raw: string, on: boolean, kind: WordKind = 'word'): Set<string> | null {
  const word = normalizeWord(raw);
  if (!word) return null;
  const next = new Set(muted);
  if (on) next.add(wordKey(word, kind));
  else next.delete(wordKey(word, kind));
  return next;
}

// The blogs followed in a set, in the order they were added.
export const followedBlogs = (muted: ReadonlySet<string>): string[] => [...muted].filter((n) => n.startsWith(FOLLOW_BLOG_PREFIX)).map((n) => n.slice(FOLLOW_BLOG_PREFIX.length));

// The set with the blog followed (or not, when `on` is false). The input is left alone.
export function setBlogFollowed(muted: ReadonlySet<string>, name: string, on: boolean): Set<string> {
  const next = new Set(muted);
  if (on) next.add(FOLLOW_BLOG_PREFIX + name);
  else next.delete(FOLLOW_BLOG_PREFIX + name);
  return next;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const wordRegex = (word: string) => new RegExp(`(?<![\\p{L}\\p{N}])${escape(word).replace(/ /g, '\\s+')}(?![\\p{L}\\p{N}])`, 'iu');

// For a post: the first of the words it holds (as a whole word, like wordMatcher), or null. For the few posts on screen, not the whole list.
export function wordFinder(words: readonly string[]): (post: FoundIn) => string | null {
  const tests = words.map((w) => [w, wordRegex(w)] as const);
  return (post) => tests.find(([, re]) => re.test(post.title) || re.test(post.summary))?.[0] ?? null;
}

// A test for a post: true when it holds any of the words as a whole word (so "go" does not match "google"; "c++" and "node.js" work
// because the check is on letters and digits around the match, not on a word boundary). Built once per change of the words.
export function wordMatcher(words: readonly string[]): (post: FoundIn) => boolean {
  if (!words.length) return () => false;
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${words.map((w) => escape(w).replace(/ /g, '\\s+')).join('|')})(?![\\p{L}\\p{N}])`, 'iu');
  return (post) => re.test(post.title) || re.test(post.summary);
}
