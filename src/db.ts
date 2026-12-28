import pg from 'pg';
import { config } from './config.js';
import { logger } from './logger.js';

/** A pool keeps a few connections open and reuses them between requests. */
export const pool = new pg.Pool({
  connectionString: config.DATABASE_URL,
  max: 10,
  // Fail fast rather than letting requests hang when the database is down.
  connectionTimeoutMillis: 5_000,
  statement_timeout: 10_000,
});

// An idle connection can drop (e.g. a database restart). Without this listener
// Node would treat it as an uncaught error and crash the whole process.
pool.on('error', (error) => logger.error({ err: error }, 'idle database connection failed'));

/**
 * Anything that can run a query: the pool, or one client inside a transaction.
 * Functions that accept a `Db` can therefore be used in both situations.
 */
export type Db = pg.Pool | pg.PoolClient;

/**
 * Runs `work` inside a transaction: either every statement is saved, or, if
 * anything throws, none of them are.
 */
export async function inTransaction<T>(work: (tx: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let broken: Error | undefined;
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    // If even ROLLBACK fails, the connection is unusable: tell the pool to
    // destroy it rather than hand it to the next request.
    await client.query('ROLLBACK').catch((e: Error) => (broken = e));
    throw error;
  } finally {
    client.release(broken);
  }
}
