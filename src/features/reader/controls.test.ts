import test from 'node:test';
import assert from 'node:assert/strict';
import { crossedTop, keyAction, moveIndex } from './controls.ts';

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

test('a row whose bottom edge left the top of the screen during this scroll has crossed', () => {
  assert.equal(crossedTop(-10, 50), true, 'it was 40px below the top before');
  assert.equal(crossedTop(0, 1), true, 'its bottom reaches the top exactly');
  assert.equal(crossedTop(-500, 800), true, 'a fast scroll past several rows');
});

test('rows still visible, already above the top, or scrolled up past do not cross', () => {
  assert.equal(crossedTop(20, 50), false, 'still on screen');
  assert.equal(crossedTop(-100, 50), false, 'it was already above the top before this scroll');
  assert.equal(crossedTop(-10, -50), false, 'scrolling up');
  assert.equal(crossedTop(-10, 0), false, 'no scroll');
});

test('a different top edge, for a header the page keeps on screen', () => {
  assert.equal(crossedTop(50, 30, 60), true);
  assert.equal(crossedTop(70, 30, 60), false);
});
