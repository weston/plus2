const { randomBytes } = require('node:crypto');
const { resolve } = require('node:path');
const { DataSource } = require('typeorm');
const { Client } = require('pg');

// Tests never read the API's .env. The PostgreSQL suite owns one disposable,
// randomly named local database per test. The default suite runs in memory.
async function testDatabase(t, {migrationsRun = true} = {}) {
  const options = {
    entities: [resolve(__dirname, '../dist/**/*.entity.js')],
    migrations: [resolve(__dirname, '../dist/database/migrations/*.js')],
    migrationsRun,
  };
  let db;
  if (process.env.PLUS2_TEST_POSTGRES === '1') {
    const host = process.env.PLUS2_TEST_PGHOST || '127.0.0.1';
    if (!host.startsWith('/') && !['127.0.0.1', 'localhost', '::1'].includes(host)) {
      throw Error('Use a local PostgreSQL server for tests');
    }
    const port = Number(process.env.PLUS2_TEST_PGPORT || 5432);
    const user = process.env.PLUS2_TEST_PGUSER || 'postgres';
    const password = process.env.PLUS2_TEST_PGPASSWORD || 'postgres';
    const database = 'plus2_test_' + randomBytes(10).toString('hex');
    const admin = new Client({host, port, user, password, database: 'postgres', ssl: false});
    await admin.connect();
    try {
      await admin.query('CREATE DATABASE ' + database);
    } catch (error) {
      await admin.end();
      throw error;
    }
    t.after(async () => {
      try {
        if (db?.isInitialized) await db.destroy();
        await admin.query('DROP DATABASE ' + database);
      } finally {
        await admin.end();
      }
    });
    db = new DataSource({...options, type: 'postgres', host, port, username: user, password, database, ssl: false});
  } else {
    db = new DataSource({...options, type: 'better-sqlite3', database: ':memory:'});
    t.after(async () => { if (db.isInitialized) await db.destroy(); });
  }
  return db.initialize();
}

// Force a real database write to fail while the transaction is in progress.
async function interruptWrites(repo, operation = 'UPDATE', activeOnly = false) {
  const table = repo.metadata.tableName;
  if (repo.manager.connection.options.type === 'postgres') {
    await repo.query(`CREATE OR REPLACE FUNCTION fail_write() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'interruption'; END; $$ LANGUAGE plpgsql`);
    await repo.query(`CREATE TRIGGER fail BEFORE ${operation} ON ${table} FOR EACH ROW
      ${activeOnly ? 'WHEN (NEW.is_active)' : ''} EXECUTE FUNCTION fail_write()`);
    return () => repo.query('DROP TRIGGER fail ON ' + table);
  }
  await repo.query(`CREATE TRIGGER fail BEFORE ${operation} ON ${table}
    ${activeOnly ? 'WHEN NEW.is_active = 1' : ''} BEGIN SELECT RAISE(ABORT, 'interruption'); END`);
  return () => repo.query('DROP TRIGGER fail');
}

module.exports = {testDatabase, interruptWrites};
