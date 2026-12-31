import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { scheduledJob, vpsTriggers } from './schedule.ts';

test('the VPS schedules all five jobs across an hour boundary', () => {
  for (let m = 0; m <= 60; m++) {
    const time = Date.UTC(2026, 11, 31, 23, m);
    const jobs = vpsTriggers(new Date(time).getUTCMinutes()).map(trigger => scheduledJob(trigger, time));
    const expected = [m % 2 === 0 ? 'news' : 'discovery', 'cards'];
    if (m % 5 === 0) expected.push('curated');
    if (m % 5 === 2) expected.push('user');
    assert.deepEqual(jobs, expected, `minute ${m}`);
  }
});

test('Wrangler runs curated ingest locally without production routes or timers', () => {
  const path = fileURLToPath(new URL('../wrangler.jsonc', import.meta.url));
  const { config, error } = ts.readConfigFile(path, ts.sys.readFile);
  assert.equal(error, undefined);
  assert.equal(config.routes, undefined);
  assert.equal(config.triggers, undefined);
  assert.equal(config.workers_dev, false);
  assert.equal(config.vars.SITE_ORIGIN, 'http://127.0.0.1:8787');
  assert.equal(scheduledJob('*/5 * * * *', 120_000), 'curated');
});
