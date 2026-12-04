import pg from 'pg';
import { env } from '../config/env.js';

const { Pool, types } = pg;

// Return NUMERIC (OID 1700) as JavaScript float numbers for cleaner JSON responses
types.setTypeParser(1700, (value) => (value === null ? null : Number.parseFloat(value)));

export function createPool(connectionString = env.databaseUrl) {
  return new Pool({
    connectionString,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30000,
  });
}

export const defaultPool = createPool();

/**
 * Execute a callback inside a PostgreSQL transaction.
 */
export async function withTransaction(db, callback) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
