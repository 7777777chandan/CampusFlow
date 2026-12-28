import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { inTransaction } from './db.js';

// npm scripts always run from the project root, so this works for both
// the TypeScript sources and the compiled dist/ folder.
const MIGRATIONS_DIR = path.resolve('migrations');

/**
 * Applies every .sql file in migrations/ that has not run yet, in name order.
 * The schema_migrations table remembers what has been applied.
 *
 * Everything happens in one transaction, so a failing file leaves the database
 * exactly as it was.
 */
export async function runMigrations(): Promise<string[]> {
  const files = (await readdir(MIGRATIONS_DIR)).filter((name) => name.endsWith('.sql')).sort();

  return inTransaction(async (tx) => {
    // If two servers start together, the second waits here until the first is
    // done. The number is arbitrary; it only has to be the same everywhere.
    await tx.query('SELECT pg_advisory_xact_lock(727274)');
    await tx.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`);

    const { rows } = await tx.query<{ name: string }>('SELECT name FROM schema_migrations');
    const done = new Set(rows.map((row) => row.name));
    const pending = files.filter((name) => !done.has(name));

    for (const name of pending) {
      await tx.query(await readFile(path.join(MIGRATIONS_DIR, name), 'utf8'));
      await tx.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
    }
    return pending;
  });
}
