import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync, statSync } from 'node:fs';

function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function storage(filename) {
  const db = new DatabaseSync(filename, { open: false });
  // Deployment must never bootstrap an empty replacement database.
  if (!statSync(filename).size) throw Error('Empty SQLite database');
  db.open();
  db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON');
  transaction(db, () => {
    const done = db.prepare('SELECT name FROM d1_migrations ORDER BY id').all();
    const files = readdirSync('migrations').filter(f => f.endsWith('.sql')).sort();
    if (!done.length || done.some(({name}, i) => name !== files[i])) throw Error('Unexpected migration history');
    for (const name of files.slice(done.length)) {
      db.exec(readFileSync('migrations/' + name, 'utf8'));
      db.prepare('INSERT INTO d1_migrations(name) VALUES(?)').run(name);
    }
    db.prepare('SELECT count(*) FROM users').get();
    db.prepare('SELECT count(*) FROM aster_kv').get();
    if (db.prepare('PRAGMA foreign_key_check').get()) throw Error('Invalid foreign keys');
  });
  function statement(sql, args = []) {
    const execute = () => ({ success: true, results: db.prepare(sql).all(...args) });
    return {
      bind: (...values) => statement(sql, values),
      first: async () => db.prepare(sql).get(...args) ?? null,
      all: async () => execute(),
      run: async () => execute(),
      execute,
    };
  }
  const DB = {
    prepare: statement,
    batch: async list => transaction(db, () => list.map(s => s.execute())),
  };
  const FEEDS = {
    async get(key, type) {
      const row = db.prepare('SELECT value FROM aster_kv WHERE key=? AND (expires IS NULL OR expires>unixepoch())').get(key);
      if (!row) return null;
      if (type === 'json') return JSON.parse(row.value);
      if (type === 'stream') return new Response(row.value).body;
      return row.value;
    },
    async put(key, value, options) {
      const ttl = options?.expirationTtl ?? null;
      db.prepare('INSERT OR REPLACE INTO aster_kv VALUES(?,?,unixepoch()+?)').run(key, value, ttl);
    },
    async delete(key) { db.prepare('DELETE FROM aster_kv WHERE key=?').run(key); },
  };
  return { db, DB, FEEDS };
}
