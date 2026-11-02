// Keyboard shortcuts for the list: j and k move between posts, s saves, m marks read or unread, o opens.
export type KeyAction = 'next' | 'prev' | 'save' | 'read' | 'open';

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
