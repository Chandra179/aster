import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { migrationFiles, skip } from './test-support/test-db.ts';

const sqlite = await import('node:sqlite').catch(() => null);
const apply = (db: InstanceType<NonNullable<typeof sqlite>['DatabaseSync']>, file: string) => db.exec(readFileSync(new URL(`../../migrations/${file}`, import.meta.url), 'utf8'));

test('migrations are numbered in order with no gaps, so wrangler applies them in the order the tests do', { skip }, () => {
  const files = migrationFiles();
  assert.deepEqual(files.map((f) => Number(f.slice(0, 4))), files.map((_, i) => i + 1));
});

test('0008 deletes every stored summary and leaves the daily counts', { skip }, () => {
  const db = new sqlite!.DatabaseSync(':memory:');
  for (const file of migrationFiles().filter((f) => f < '0008')) apply(db, file);
  const add = db.prepare('INSERT INTO summaries (link, bullets, model, created_at) VALUES (?, ?, ?, ?)');
  add.run('https://example.com/old', '["a"]', 'model|p3', 1);
  add.run('https://example.com/older', '["b"]', 'model', 2);
  db.prepare("INSERT INTO summary_usage (day, user_id, n) VALUES ('2026-11-01', '*', 7)").run();

  apply(db, '0008_purge_old_summaries.sql');

  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM summaries').get() as { n: number }).n, 0);
  assert.equal((db.prepare("SELECT n FROM summary_usage WHERE user_id = '*'").get() as { n: number }).n, 7);
});
