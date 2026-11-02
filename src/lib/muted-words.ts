// Words the visitor muted: a Tech post whose title or summary contains one is left out. They are kept in the same set as the
// muted blogs (and so are saved, synced and cleared with them), each as `word:<text>` so that it can never be a blog's name.
export const WORD_PREFIX = 'word:';
export const MAX_WORD_LENGTH = 40;
// Words and blogs share the 200 a visitor may keep on the server, so the words stop well short of it.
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

export const wordKey = (word: string): string => WORD_PREFIX + word;

// The muted words in a muted set, in the order they were added.
export function mutedWords(muted: ReadonlySet<string>): string[] {
  return [...muted].filter((n) => n.startsWith(WORD_PREFIX)).map((n) => n.slice(WORD_PREFIX.length));
}

// The set with the word added (or removed, when `on` is false). The input is left alone. Returns null for a word that cannot be used.
export function setWordMuted(muted: ReadonlySet<string>, raw: string, on: boolean): Set<string> | null {
  const word = normalizeWord(raw);
  if (!word) return null;
  const next = new Set(muted);
  if (on) next.add(wordKey(word));
  else next.delete(wordKey(word));
  return next;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A test for a post: true when it holds any of the words as a whole word (so "go" does not match "google"; "c++" and "node.js" work
// because the check is on letters and digits around the match, not on a word boundary). Built once per change of the words.
export function wordMatcher(words: readonly string[]): (post: FoundIn) => boolean {
  if (!words.length) return () => false;
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${words.map((w) => escape(w).replace(/ /g, '\\s+')).join('|')})(?![\\p{L}\\p{N}])`, 'iu');
  return (post) => re.test(post.title) || re.test(post.summary);
}
