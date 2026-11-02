import test from 'node:test';
import assert from 'node:assert/strict';
import { keyAction, moveIndex } from './keys.ts';

const none = { ctrl: false, meta: false, alt: false };

test('the list keys map to actions, in either case', () => {
  assert.equal(keyAction('j', none, false), 'next');
  assert.equal(keyAction('K', none, false), 'prev');
  assert.equal(keyAction('s', none, false), 'save');
  assert.equal(keyAction('m', none, false), 'read');
  assert.equal(keyAction('o', none, false), 'open');
  assert.equal(keyAction('x', none, false), null);
});

test('typing and browser shortcuts are left alone', () => {
  assert.equal(keyAction('j', none, true), null);
  assert.equal(keyAction('s', { ...none, ctrl: true }, false), null);
  assert.equal(keyAction('k', { ...none, meta: true }, false), null);
  assert.equal(keyAction('m', { ...none, alt: true }, false), null);
});

test('moving starts at the first row and stops at both ends', () => {
  assert.equal(moveIndex(-1, 5, 'next'), 0);
  assert.equal(moveIndex(-1, 5, 'prev'), 0);
  assert.equal(moveIndex(2, 5, 'next'), 3);
  assert.equal(moveIndex(4, 5, 'next'), 4);
  assert.equal(moveIndex(0, 5, 'prev'), 0);
  assert.equal(moveIndex(3, 0, 'next'), -1);
});
