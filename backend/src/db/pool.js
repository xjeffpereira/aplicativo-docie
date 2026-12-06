import pg from 'pg';
import { env } from '../config/env.js';

const { Pool, types } = pg;

// Return NUMERIC (OID 1700) as JavaScript float numbers for cleaner JSON responses
types.setTypeParser(1700, (value) => (value === null ? null : Number.parseFloat(value)));

export function shouldUseSsl(connectionString, envFlag = process.env.DATABASE_SSL) {
  if (envFlag === 'false') return false;
  if (envFlag === 'true') return true;
  if (!connectionString || typeof connectionString !== 'string') return false;
  if (connectionString.includes('sslmode=require')) return true;

  try {
    const parsed = new URL(connectionString);
    const host = parsed.hostname;
    if (!host) return false;
    return !['localhost', '127.0.0.1', '::1', 'postgres'].includes(host);
  } catch {
    return false;
  }
}

export function createPool(connectionString = env.databaseUrl, extraOptions = {}) {
  const sslConfig = shouldUseSsl(connectionString)
    ? { rejectUnauthorized: process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== 'false' }
    : undefined;

  return new Pool({
    connectionString,
    ssl: sslConfig,
    connectionTimeoutMillis: 10000,
    idleTimeoutMillis: 30000,
    ...extraOptions,
  });
}

let lazyDefaultPool = null;

export function getDefaultPool() {
  if (!lazyDefaultPool) {
    lazyDefaultPool = createPool();
  }
  return lazyDefaultPool;
}

export const defaultPool = new Proxy(
  {},
  {
    get(_target, prop) {
      const pool = getDefaultPool();
      const value = pool[prop];
      return typeof value === 'function' ? value.bind(pool) : value;
    },
  }
);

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
