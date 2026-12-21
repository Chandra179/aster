// Keyboard shortcuts for the list: j and k move between posts, s saves, m marks read or unread, o opens.
type KeyAction = 'next' | 'prev' | 'save' | 'read' | 'open';

const ACTIONS: Record<string, KeyAction> = { j: 'next', k: 'prev', s: 'save', m: 'read', o: 'open' };

// What a key press asks for, or null. Nothing happens while the visitor types in a field or holds Ctrl, Cmd or Alt, so the
// browser's own shortcuts (Ctrl+S, Cmd+K, ...) are left alone. Shift is allowed so Caps Lock does not break the keys.
export function keyAction(key: string, mods: { ctrl: boolean; meta: boolean; alt: boolean }, typing: boolean): KeyAction | null {
  if (typing || mods.ctrl || mods.meta || mods.alt) return null;
  return ACTIONS[key.toLowerCase()] ?? null;
}

// The row to move to from `current` (-1 for none yet) among `count` rows: the first row for either key when none is current,
// otherwise one step, stopping at the ends. -1 when there are no rows.
export function moveIndex(current: number, count: number, action: 'next' | 'prev'): number {
  if (count <= 0) return -1;
  if (current < 0) return 0;
  return action === 'next' ? Math.min(current + 1, count - 1) : Math.max(current - 1, 0);
}

// "Mark read when scrolled past": a post counts as passed when it left the top of the screen while the page scrolled down. Pure.

// `bottom` is the row's bottom edge now, `delta` how far the page scrolled down since the last check, `top` the top edge of the screen.
// The row crossed if its bottom is at or above the top now but was below it before the scroll (bottom + delta). A row that was already
// above the top (the page was restored part-way, or the list was redrawn) did not cross, and scrolling up never crosses.
export const crossedTop = (bottom: number, delta: number, top = 0): boolean => delta > 0 && bottom <= top && bottom + delta > top;

// Reader preferences sync through the muted set as `pref:<name>` entries.
const PREF_PREFIX = 'pref:';
// Mark a post read once it has scrolled off the top of the screen. Off unless the entry is in the set.
export const SCROLL_READ_KEY = PREF_PREFIX + 'scroll-read';
export const scrollReadOn = (muted: ReadonlySet<string>): boolean => muted.has(SCROLL_READ_KEY);
export const isReaderPreferenceKey = (name: string): boolean => name.startsWith(PREF_PREFIX);
