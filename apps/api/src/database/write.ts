import { DataSource, EntityManager } from 'typeorm';

export function isUniqueViolation(error: unknown): boolean {
  const code = (error as { code?: string })?.code;
  return code === '23505' || code === 'SQLITE_CONSTRAINT_UNIQUE' ||
    code === 'SQLITE_CONSTRAINT_PRIMARYKEY';
}

// better-sqlite3 shares a connection. Overlapping transactions on that
// connection would become nested savepoints and could roll one another back.
const tails = new WeakMap<DataSource, Promise<void>>();

export function writeTransaction<T>(manager: EntityManager, fn: (tx: EntityManager) => Promise<T>): Promise<T> {
  if (manager.queryRunner?.isTransactionActive) return fn(manager);
  const db = manager.connection;
  if (db.options.type !== 'better-sqlite3') return manager.transaction(fn);
  const result = (tails.get(db) ?? Promise.resolve()).then(() => manager.transaction(fn));
  tails.set(db, result.then(() => undefined, () => undefined));
  return result;
}
