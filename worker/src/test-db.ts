import { readFileSync } from 'node:fs';

// The SQL runs against real SQLite (node:sqlite) loaded with the real migrations. Tests skip on a Node without it.
const sqlite = await import('node:sqlite').catch(() => null);
export const skip = !sqlite && 'node:sqlite is not available';

export function fakeD1() {
  const db = new sqlite!.DatabaseSync(':memory:');
  for (const file of ['0001_init.sql', '0002_saved.sql', '0003_user_feeds.sql', '0004_summaries.sql', '0005_news.sql']) {
    db.exec(readFileSync(new URL(`../../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const stmt = (sql: string, params: unknown[] = []) => ({
    bind: (...p: unknown[]) => stmt(sql, p),
    first: async () => db.prepare(sql).get(...(params as never[])) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...(params as never[])) }),
    run: async () => {
      db.prepare(sql).run(...(params as never[]));
      return { success: true };
    },
  });
  const d1 = {
    prepare: (sql: string) => stmt(sql),
    batch: async (list: ReturnType<typeof stmt>[]) => {
      db.exec('BEGIN');
      try {
        for (const s of list) await s.run();
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
      return [];
    },
  };
  return { db, d1: d1 as unknown as D1Database };
}
