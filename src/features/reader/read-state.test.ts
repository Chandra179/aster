import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  STORAGE_KEY, applyPending, applySavePending, clearConfirmedSaves, loadSavePending, loadSaved, recordSave, saveSaved, saveSavePending, setSaved, unsetSaved, type SavedMap, type SavePendingMap, clearConfirmed, clearLocalState, getSyncedUser, isRead, loadPending, loadRead, markAllRead,
  markAllUnread, markRead, markUnread, recordChange, saveRead, savePending, type PendingMap, type ReadMap, type StorageLike,
} from './read-state.ts';

const memory = (initial?: string): StorageLike & { value: string | null } => {
  const s = { value: initial ?? null, getItem: () => s.value, setItem: (_k: string, v: string) => void (s.value = v) };
  return s;
};
const keyed = (initial: Record<string, string> = {}): StorageLike => {
  const m = new Map(Object.entries(initial));
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) };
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

test('pending changes: the latest per post wins and they overlay a server map', () => {
  const pending: PendingMap = {};
  recordChange(pending, 'a', true, 1);
  recordChange(pending, 'a', false, 2);
  recordChange(pending, 'b', true, 3);
  const map: ReadMap = { a: 10, c: 11 };
  applyPending(map, pending);
  assert.deepEqual(map, { b: 3, c: 11 });
});

test('clearConfirmed keeps a change that was edited while the request was in flight', () => {
  const pending: PendingMap = {};
  recordChange(pending, 'a', true, 1);
  recordChange(pending, 'b', true, 1);
  recordChange(pending, 'a', false, 2); // edited after the batch [a@1, b@1] was sent
  clearConfirmed(pending, [['a', 1], ['b', 1]]);
  assert.deepEqual(pending, { a: { read: false, at: 2 } });
});

test('pending changes survive a save and load; garbage is ignored', () => {
  const store = keyed();
  const pending: PendingMap = {};
  recordChange(pending, 'a', true, 5);
  savePending(store, pending);
  assert.deepEqual(loadPending(store), pending);
  assert.deepEqual(loadPending(keyed({ 'reads:pending:v1': '{"a":{"read":"x"}}' })), {});
  assert.deepEqual(loadPending(null), {});
});

test('synced user and clearing local state on sign-out', () => {
  const store = keyed();
  assert.equal(getSyncedUser(store), null);
  store.setItem('reads:synced-user:v1', 'u1');
  assert.equal(getSyncedUser(store), 'u1');
  clearLocalState(store);
  assert.equal(getSyncedUser(store), null);
});

const ITEM = { source: 'Netflix', title: 'T', date: '2026-10-28T00:00:00Z' };

test('saved posts survive a save and load, never expire, and garbage is ignored', () => {
  const store = keyed();
  const saved: SavedMap = {};
  setSaved(saved, 'a', ITEM, 1); // saved a long time ago
  setSaved(saved, 'a', ITEM, 99); // saving again keeps the first time
  assert.equal(saved.a.at, 1);
  saveSaved(store, saved);
  assert.deepEqual(loadSaved(store), saved);
  unsetSaved(saved, 'a');
  assert.deepEqual(saved, {});
  assert.deepEqual(loadSaved(keyed({ 'reads:saved:v1': '{"a":{"at":1,"item":{"title":3}}}' })), {});
  assert.deepEqual(loadSaved(null), {});
});

test('save changes queue, apply on top of the server copy, and keep edits made in flight', () => {
  const pending: SavePendingMap = {};
  recordSave(pending, 'a', true, ITEM, 1);
  recordSave(pending, 'b', true, ITEM, 1);
  recordSave(pending, 'b', false, ITEM, 2);
  assert.deepEqual(pending.b, { saved: false, at: 2 });
  const store = keyed();
  saveSavePending(store, pending);
  assert.deepEqual(loadSavePending(store), pending);
  assert.deepEqual(loadSavePending(keyed({ 'reads:saved-pending:v1': '{"a":{"saved":true,"at":1}}' })), {}, 'a save without an item is dropped');

  const server: SavedMap = { b: { at: 0, item: ITEM }, c: { at: 0, item: ITEM } };
  applySavePending(server, pending);
  assert.deepEqual(Object.keys(server).sort(), ['a', 'c']);

  recordSave(pending, 'a', false, ITEM, 3); // edited after [a@1] was sent
  clearConfirmedSaves(pending, [['a', 1], ['b', 2]]);
  assert.deepEqual(pending, { a: { saved: false, at: 3 } });
});

test('signing out also forgets saved posts', () => {
  const store = keyed();
  saveSaved(store, { a: { at: 1, item: ITEM } });
  clearLocalState(store);
  assert.deepEqual(loadSaved(store), {});
});
