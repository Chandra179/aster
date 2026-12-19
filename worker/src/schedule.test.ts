import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { scheduledJob } from './schedule.ts';

test('three configured triggers preserve all five jobs across an hour boundary', () => {
  const path = fileURLToPath(new URL('../wrangler.jsonc', import.meta.url));
  const { config, error } = ts.readConfigFile(path, ts.sys.readFile);
  assert.equal(error, undefined);
  const [feeds, cards, shared, ...extra] = config.triggers.crons;
  assert.deepEqual(extra, []);
  assert.equal(cards, '* * * * *');
  assert.equal(shared, '0-59 * * * *');
  const [minutes, ...fields] = feeds.split(' ');
  assert.deepEqual(fields, ['*', '*', '*', '*']);
  const feedMinutes = minutes.split(',').map(Number);
  for (let m = 0; m <= 60; m++) {
    const time = Date.UTC(2026, 11, 31, 23, m);
    assert.equal(scheduledJob(cards, time), 'cards');
    assert.equal(scheduledJob(shared, time), m % 2 === 0 ? 'news' : 'discovery');
    assert.equal(feedMinutes.includes(m % 60), m % 5 === 0 || m % 5 === 2);
    if (m % 5 === 0) assert.equal(scheduledJob(feeds, time), 'curated');
    if (m % 5 === 2) assert.equal(scheduledJob(feeds, time), 'user');
  }
});

test('previous triggers still route correctly during deployment', () => {
  assert.equal(scheduledJob('*/2 * * * *', 0), 'news');
  assert.equal(scheduledJob('1-59/2 * * * *', 60_000), 'discovery');
  assert.equal(scheduledJob('2-59/5 * * * *', 120_000), 'user');
  assert.equal(scheduledJob('*/5 * * * *', 0), 'curated');
});
