import assert from 'node:assert/strict';
import test from 'node:test';
import { personalLabels } from './feed-view.ts';

test('personal source suffixes cannot collide with a publisher or another feed', () => {
  const labels = personalLabels(['Publisher', 'Publisher (mine)'], new Set(['Publisher', 'Publisher (mine 2)']));
  assert.equal(labels.get('Publisher'), 'Publisher (mine 3)');
  assert.equal(labels.get('Publisher (mine)'), 'Publisher (mine)');
});
