// The console's database: one SQLite file. CONSOLE_DB_PATH, else <CONSOLE_DATA_DIR>/console.sqlite, else .data/console.sqlite.
import path from 'path';
import fs from 'fs';

let db: import('better-sqlite3').Database | null = null;

function getDb(): import('better-sqlite3').Database {
  if (db) return db;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const Database = require('better-sqlite3');
  const file = process.env.CONSOLE_DB_PATH || path.join(/* turbopackIgnore: true */ process.env.CONSOLE_DATA_DIR || path.join(/* turbopackIgnore: true */ process.cwd(), '.data'), 'console.sqlite');   // runtime data: never part of the build
  if (file !== ':memory:') fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(file), { recursive: true, mode: 0o700 });
  db = new Database(file) as import('better-sqlite3').Database;
  db.pragma('foreign_keys = ON');
  if (file !== ':memory:') { db.pragma('journal_mode = WAL'); db.pragma('busy_timeout = 5000'); try { fs.chmodSync(/* turbopackIgnore: true */ file, 0o600); } catch { /* not ours to change */ } }
  return db;
}

/** Apply every migrations/*.sql file in name order, one statement at a time. Statements are idempotent (IF NOT EXISTS);
 *  an ALTER TABLE ADD COLUMN that finds the column already there is skipped. */
export function initializeDb(): void {
  const database = getDb();
  const dir = path.join(process.cwd(), 'migrations');
  for (const f of fs.readdirSync(dir).filter(n => n.endsWith('.sql')).sort()) {
    const text = fs.readFileSync(path.join(dir, f), 'utf-8').split('\n').filter(l => !l.trim().startsWith('--')).join('\n');
    for (const stmt of text.split(/;\s*(?:\n|$)/).map(x => x.trim()).filter(Boolean)) {
      try { database.exec(stmt); }
      catch (e) { if (!/duplicate column name/i.test((e as Error).message)) throw e; }
    }
  }
}

/** Test helper: drop the connection so the next call opens a fresh database. */
export function resetLocalDb(): void {
  db?.close();
  db = null;
}

export function query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): T[] {
  return getDb().prepare(sql).all(...(params as never[])) as T[];
}

export function queryFirst<T = Record<string, unknown>>(sql: string, params: unknown[] = []): T | null {
  return (getDb().prepare(sql).get(...(params as never[])) as T | undefined) ?? null;
}

export function execute(sql: string, params: unknown[] = []): { success: boolean; lastInsertRowid?: number | bigint; changes?: number } {
  const r = getDb().prepare(sql).run(...(params as never[]));
  return { success: true, lastInsertRowid: r.lastInsertRowid, changes: r.changes };
}

export function executeMany(statements: { sql: string; params: unknown[] }[]): boolean {
  const database = getDb();
  database.transaction(() => {
    for (const { sql, params } of statements) database.prepare(sql).run(...(params as never[]));
  })();
  return true;
}

/** Run a whole SQL script (seed files). Scripts and tests only. */
export function execScript(sql: string): void {
  getDb().exec(sql);
}
