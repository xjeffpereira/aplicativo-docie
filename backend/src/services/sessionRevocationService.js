import { logEvent } from '../middleware/observabilityMiddleware.js';

/**
 * Hybrid session revocation store using an in-memory map backed by PostgreSQL `revoked_tokens`.
 * Fails closed on unexpected database errors; only tolerates missing table (`42P01`) in minimal test doubles.
 */
export function createSessionRevocationStore(db) {
  const memoryRevoked = new Map();

  function pruneExpired(nowMs = Date.now()) {
    for (const [jti, expMs] of memoryRevoked.entries()) {
      if (expMs <= nowMs) {
        memoryRevoked.delete(jti);
      }
    }
  }

  async function revoke(jti, expSeconds) {
    if (!jti) return false;
    const expMs = expSeconds ? Number(expSeconds) * 1000 : Date.now() + 12 * 60 * 60 * 1000;
    memoryRevoked.set(jti, expMs);
    pruneExpired();

    if (db && typeof db.query === 'function') {
      try {
        await db.query(
          `INSERT INTO revoked_tokens (jti, expires_at)
           VALUES ($1, $2)
           ON CONFLICT (jti) DO UPDATE SET expires_at = EXCLUDED.expires_at`,
          [jti, new Date(expMs).toISOString()]
        );
      } catch (err) {
        if (err?.code !== '42P01') {
          logEvent('error', 'Failed to persist revoked token', {
            errorName: err?.name,
            errorCode: err?.code,
          });
          throw err;
        }
        return true;
      }

      try {
        await db.query(`DELETE FROM revoked_tokens WHERE expires_at <= NOW()`);
      } catch {
        // Opportunistic cleanup should never break logout
      }
    }
    return true;
  }

  async function isRevoked(jti) {
    if (!jti) return false;
    const nowMs = Date.now();
    pruneExpired(nowMs);
    const cachedExp = memoryRevoked.get(jti);
    if (cachedExp && cachedExp > nowMs) {
      return true;
    }

    if (db && typeof db.query === 'function') {
      try {
        const { rows } = await db.query(
          `SELECT 1 FROM revoked_tokens WHERE jti = $1 AND expires_at > NOW() LIMIT 1`,
          [jti]
        );
        if (rows.length > 0) {
          return true;
        }
      } catch (err) {
        if (err?.code !== '42P01') {
          logEvent('error', 'Failed to verify revoked token', {
            errorName: err?.name,
            errorCode: err?.code,
          });
          throw err;
        }
      }
    }
    return false;
  }

  return { revoke, isRevoked };
}
