import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STORAGE_KEY, isRead, loadRead, markAllRead, markAllUnread, markRead, markUnread, saveRead, type StorageLike } from './read-state.ts';

const memory = (initial?: string): StorageLike & { value: string | null } => {
  const s = { value: initial ?? null, getItem: () => s.value, setItem: (_k: string, v: string) => void (s.value = v) };
  return s;
};
const NOW = Date.UTC(2026, 9, 28);
const DAY = 24 * 60 * 60 * 1000;

test('marked posts survive a save and load', () => {
  const store = memory();
  const map = loadRead(store, NOW);
  markRead(map, 'https://a.example/1', NOW);
  saveRead(store, map);
  const again = loadRead(store, NOW + DAY);
  assert.equal(isRead(again, 'https://a.example/1'), true);
  assert.equal(isRead(again, 'https://a.example/2'), false);
});

test('marking read twice keeps the first time; marking unread removes it', () => {
  const map = {};
  markRead(map, 'l', 1);
  markRead(map, 'l', 2);
  assert.deepEqual(map, { l: 1 });
  markUnread(map, 'l');
  assert.equal(isRead(map, 'l'), false);
});

test('markAllRead marks every given link', () => {
  const map = {};
  markAllRead(map, ['a', 'b', 'c'], NOW);
  assert.deepEqual(Object.keys(map), ['a', 'b', 'c']);
});

test('markAllUnread clears only the given links', () => {
  const map = {};
  markAllRead(map, ['a', 'b', 'c'], NOW);
  markAllUnread(map, ['a', 'c']);
  assert.deepEqual(Object.keys(map), ['b']);
});

test('entries older than a year are dropped on load', () => {
  const store = memory(JSON.stringify({ old: NOW - 366 * DAY, fresh: NOW - 364 * DAY }));
  assert.deepEqual(Object.keys(loadRead(store, NOW)), ['fresh']);
});

test('corrupt or malformed data gives an empty map', () => {
  assert.deepEqual(loadRead(memory('{not json'), NOW), {});
  assert.deepEqual(loadRead(memory('[1,2]'), NOW), {});
  assert.deepEqual(loadRead(memory(JSON.stringify({ a: 'x' })), NOW), {});
});

test('storage that is missing or throws does not break anything', () => {
  const throwing: StorageLike = {
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {
      throw new Error('quota');
    },
  };
  assert.deepEqual(loadRead(null, NOW), {});
  assert.deepEqual(loadRead(throwing, NOW), {});
  assert.doesNotThrow(() => saveRead(throwing, { a: 1 }));
  assert.doesNotThrow(() => saveRead(null, { a: 1 }));
  assert.equal(typeof STORAGE_KEY, 'string');
});
