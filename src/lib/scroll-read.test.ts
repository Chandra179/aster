import assert from 'node:assert/strict';
import test from 'node:test';
import { crossedTop } from './scroll-read.ts';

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
