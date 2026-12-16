/**
 * Database access. One SQLite file on the machine (CONSOLE_DB_PATH, default .data/console.sqlite).
 * The functions are async so callers do not depend on the driver, which is synchronous (better-sqlite3).
 */
import * as local from './localdb';

/** Apply the schema (migrations/*.sql). Idempotent: safe on every start. */
export async function initializeDb(): Promise<void> {
  local.initializeDb();
}

export async function query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return local.query<T>(sql, params);
}

export async function queryFirst<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T | null> {
  return local.queryFirst<T>(sql, params);
}

export async function execute(sql: string, params: unknown[] = []): Promise<{ success: boolean; lastInsertRowid?: number | bigint; changes?: number }> {
  return local.execute(sql, params);
}

/** Run every statement in one transaction: all or nothing. */
export async function executeMany(statements: { sql: string; params: unknown[] }[]): Promise<boolean> {
  return local.executeMany(statements);
}
