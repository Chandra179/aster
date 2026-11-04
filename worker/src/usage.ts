// Daily allowances kept in D1: one row per UTC day and user, and one row with user_id '*' for the whole site.
// summary_usage (migration 0004) limits AI summaries and coverage analysis; coverage_usage (0013) further caps coverage's
// share. feed_usage (0006) limits user-started feed fetches. Table names are these constants, never request data.
export type UsageTable = 'summary_usage' | 'feed_usage' | 'coverage_usage';

export const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

// A limit from a setting such as SUMMARY_PER_USER_DAY: a whole number above zero, else the fallback.
export const limitOf = (value: string | undefined, fallback: number): number => {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};

// Takes one unit of the day's allowance if any is left. Checking and counting are one statement, so a burst of parallel
// requests cannot all pass a check made before any of them was counted. False means the allowance is used up.
export async function take(db: D1Database, table: UsageTable, day: string, id: string, limit: number): Promise<boolean> {
  if (limit < 1) return false;
  const row = await db
    .prepare(`INSERT INTO ${table} (day, user_id, n) VALUES (?1, ?2, 1) ON CONFLICT (day, user_id) DO UPDATE SET n = n + 1 WHERE n < ?3 RETURNING n`)
    .bind(day, id, limit)
    .first<{ n: number }>();
  return row !== null;
}

// Hands back a unit taken by `take`, for work that turned out not to have used it.
export async function giveBack(db: D1Database, table: UsageTable, day: string, id: string): Promise<void> {
  await db.prepare(`UPDATE ${table} SET n = n - 1 WHERE day = ?1 AND user_id = ?2 AND n > 0`).bind(day, id).run();
}

// Takes a unit from the user's allowance and from the site's. Null when both had room; else which one is used up.
export async function takeBoth(
  db: D1Database,
  table: UsageTable,
  day: string,
  userId: string,
  limits: { user: number; site: number },
): Promise<'limit' | 'site-limit' | null> {
  // The user's own allowance first, so a user who is over it does not touch the site's count at all.
  if (!(await take(db, table, day, userId, limits.user))) return 'limit';
  if (!(await take(db, table, day, '*', limits.site))) {
    await giveBack(db, table, day, userId);
    return 'site-limit';
  }
  return null;
}

// Hands back what `takeBoth` took.
export async function giveBackBoth(db: D1Database, table: UsageTable, day: string, userId: string): Promise<void> {
  await giveBack(db, table, day, userId);
  await giveBack(db, table, day, '*');
}
