import crypto from 'node:crypto';

const SENSITIVE_KEY_NAMES = new Set([
  'password',
  'password_hash',
  'token',
  'authorization',
  'cookie',
  'set-cookie',
  'secret',
  'jwtsecret',
  'webhook_secret',
  'webhooksecret',
  'pix_key',
  'pixkey',
  'customer_phone',
  'customerphone',
  'address_street',
  'addressstreet',
  'address_number',
  'addressnumber',
  'clientsecret',
  'apitoken',
  'database_url',
  'databaseurl',
]);

export const SENSITIVE_KEYS = Object.freeze([...SENSITIVE_KEY_NAMES]);

function isSensitiveKey(key) {
  const lower = String(key).toLowerCase();
  if (SENSITIVE_KEY_NAMES.has(lower)) return true;
  return lower.includes('password') || lower.includes('secret') || lower.includes('token');
}

export function redactSensitive(value, seen = new WeakSet()) {
  if (value === null || value === undefined) return value;
  if (typeof value !== 'object') return value;
  if (value instanceof Date) return value.toISOString();
  if (seen.has(value)) return '[Circular]';
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactSensitive(item, seen));
  }

  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (isSensitiveKey(k)) {
      out[k] = '[REDACTED]';
    } else {
      out[k] = redactSensitive(v, seen);
    }
  }
  return out;
}

export function logEvent(level, message, meta = {}) {
  const entry = {
    timestamp: new Date().toISOString(),
    level,
    message,
    ...(meta && typeof meta === 'object' ? redactSensitive(meta) : {}),
  };
  const line = JSON.stringify(entry);
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }
  return entry;
}

export function requestObservabilityMiddleware({ silent = false } = {}) {
  return function observability(req, res, next) {
    const incomingId = req.get?.('x-request-id') || req.headers?.['x-request-id'];
    const validIncoming =
      typeof incomingId === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(incomingId.trim())
        ? incomingId.trim()
        : null;
    const requestId = validIncoming || crypto.randomUUID();
    const startNs = process.hrtime.bigint();

    req.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);

    if (!silent) {
      res.on('finish', () => {
        const durationMs = Number(process.hrtime.bigint() - startNs) / 1e6;
        logEvent('info', 'HTTP request completed', {
          requestId,
          method: req.method,
          path: (req.originalUrl || req.path || '').split('?')[0],
          statusCode: res.statusCode,
          durationMs: Math.round(durationMs * 100) / 100,
        });
      });
    }

    next();
  };
}
