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
  'customer_email',
  'customeremail',
  'address_zip',
  'addresszip',
  'resend_api_key',
  'resendapikey',
  'cloudinary_api_secret',
  'cloudinaryapisecret',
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

const NORMALIZED_ORDER_CODE_RE = /^DOC-[A-Za-z0-9_-]+$/i;
const NORMALIZED_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeMetricPath(rawPath) {
  const clean = String(rawPath || '/').split('?')[0] || '/';
  return (
    clean
      .split('/')
      .map((seg) => {
        if (!seg) return seg;
        if (/^\d+$/.test(seg)) return ':id';
        if (NORMALIZED_UUID_RE.test(seg)) return ':id';
        if (NORMALIZED_ORDER_CODE_RE.test(seg)) return ':orderCode';
        return seg;
      })
      .join('/') || '/'
  );
}

function percentile(sortedAsc, p) {
  if (!sortedAsc.length) return 0;
  const idx = Math.min(
    sortedAsc.length - 1,
    Math.max(0, Math.ceil((p / 100) * sortedAsc.length) - 1)
  );
  return Math.round(sortedAsc[idx] * 100) / 100;
}

/**
 * Coletor em memória com janela limitada (ring buffer) isolado por tenant para latência e taxa de erros HTTP.
 */
export function createMetricsCollector({
  maxSamples = 500,
  maxRecentErrors = 20,
  maxRoutes = 50,
  maxTenants = 100,
} = {}) {
  const startedAtMs = Date.now();
  const startedAt = new Date(startedAtMs).toISOString();
  const tenantBuckets = new Map();

  function resolveTenantKey(tenantId) {
    const parsed = Number(tenantId);
    return Number.isInteger(parsed) && parsed > 0 ? String(parsed) : 'public';
  }

  function createBucket() {
    return {
      samples: [],
      recentErrors: [],
      routeMap: new Map(),
      totalRequests: 0,
      errorCount: 0,
      clientErrorCount: 0,
      statusBuckets: { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 },
    };
  }

  function getOrCreateBucket(tenantKey) {
    let bucket = tenantBuckets.get(tenantKey);
    if (!bucket) {
      if (tenantBuckets.size >= maxTenants) {
        const oldestKey = tenantBuckets.keys().next().value;
        if (oldestKey !== undefined) tenantBuckets.delete(oldestKey);
      }
      bucket = createBucket();
      tenantBuckets.set(tenantKey, bucket);
    }
    return bucket;
  }

  function record({
    method = 'GET',
    path = '/',
    statusCode = 200,
    durationMs = 0,
    requestId = null,
    tenantId = null,
  }) {
    const safeDuration = Number.isFinite(Number(durationMs))
      ? Math.round(Math.max(0, Number(durationMs)) * 100) / 100
      : 0;
    const status = Number(statusCode) || 200;
    const normalizedPath = normalizeMetricPath(path);
    const routeKey = `${String(method || 'GET').toUpperCase()} ${normalizedPath}`;
    const bucket = getOrCreateBucket(resolveTenantKey(tenantId));

    bucket.totalRequests += 1;
    if (status >= 200 && status < 300) bucket.statusBuckets['2xx'] += 1;
    else if (status >= 300 && status < 400) bucket.statusBuckets['3xx'] += 1;
    else if (status >= 400 && status < 500) {
      bucket.statusBuckets['4xx'] += 1;
      bucket.clientErrorCount += 1;
    } else if (status >= 500) {
      bucket.statusBuckets['5xx'] += 1;
      bucket.errorCount += 1;
      bucket.recentErrors.unshift({
        timestamp: new Date().toISOString(),
        requestId: requestId || null,
        method: String(method || 'GET').toUpperCase(),
        path: normalizedPath,
        statusCode: status,
        durationMs: safeDuration,
      });
      if (bucket.recentErrors.length > maxRecentErrors) {
        bucket.recentErrors.length = maxRecentErrors;
      }
    }

    if (bucket.samples.length >= maxSamples) {
      bucket.samples.shift();
    }
    bucket.samples.push(safeDuration);

    let routeEntry = bucket.routeMap.get(routeKey);
    if (!routeEntry) {
      if (bucket.routeMap.size >= maxRoutes) {
        const oldestKey = bucket.routeMap.keys().next().value;
        if (oldestKey) bucket.routeMap.delete(oldestKey);
      }
      routeEntry = {
        route: routeKey,
        count: 0,
        errorCount: 0,
        clientErrorCount: 0,
        totalDurationMs: 0,
        maxDurationMs: 0,
      };
      bucket.routeMap.set(routeKey, routeEntry);
    }
    routeEntry.count += 1;
    if (status >= 500) routeEntry.errorCount += 1;
    else if (status >= 400) routeEntry.clientErrorCount += 1;
    routeEntry.totalDurationMs += safeDuration;
    if (safeDuration > routeEntry.maxDurationMs) {
      routeEntry.maxDurationMs = safeDuration;
    }
  }

  function summarizeBucket(bucket) {
    const sorted = [...bucket.samples].sort((a, b) => a - b);
    const sum = sorted.reduce((acc, v) => acc + v, 0);
    const avg = sorted.length ? Math.round((sum / sorted.length) * 100) / 100 : 0;
    const errorRatePercent = bucket.totalRequests
      ? Math.round((bucket.errorCount / bucket.totalRequests) * 10000) / 100
      : 0;

    const topRoutes = [...bucket.routeMap.values()]
      .sort((a, b) => b.count - a.count)
      .slice(0, 12)
      .map((entry) => ({
        route: entry.route,
        count: entry.count,
        errorCount: entry.errorCount,
        clientErrorCount: entry.clientErrorCount,
        avgDurationMs: entry.count
          ? Math.round((entry.totalDurationMs / entry.count) * 100) / 100
          : 0,
        maxDurationMs: entry.maxDurationMs,
      }));

    return {
      startedAt,
      uptimeSeconds: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
      totalRequests: bucket.totalRequests,
      statusBuckets: { ...bucket.statusBuckets },
      errorCount: bucket.errorCount,
      clientErrorCount: bucket.clientErrorCount,
      errorRatePercent,
      sampleSize: sorted.length,
      latencyMs: {
        avg,
        p50: percentile(sorted, 50),
        p95: percentile(sorted, 95),
        p99: percentile(sorted, 99),
        max: sorted.length ? sorted[sorted.length - 1] : 0,
      },
      topRoutes,
      recentErrors: [...bucket.recentErrors],
    };
  }

  function snapshot({ tenantId = null } = {}) {
    if (tenantId !== null && tenantId !== undefined) {
      const key = resolveTenantKey(tenantId);
      const bucket = tenantBuckets.get(key) || createBucket();
      return summarizeBucket(bucket);
    }

    const merged = createBucket();
    for (const bucket of tenantBuckets.values()) {
      merged.totalRequests += bucket.totalRequests;
      merged.errorCount += bucket.errorCount;
      merged.clientErrorCount += bucket.clientErrorCount;
      merged.statusBuckets['2xx'] += bucket.statusBuckets['2xx'];
      merged.statusBuckets['3xx'] += bucket.statusBuckets['3xx'];
      merged.statusBuckets['4xx'] += bucket.statusBuckets['4xx'];
      merged.statusBuckets['5xx'] += bucket.statusBuckets['5xx'];
      for (const sample of bucket.samples) {
        if (merged.samples.length >= maxSamples) merged.samples.shift();
        merged.samples.push(sample);
      }
      for (const [routeKey, entry] of bucket.routeMap.entries()) {
        const existing = merged.routeMap.get(routeKey);
        if (existing) {
          existing.count += entry.count;
          existing.errorCount += entry.errorCount;
          existing.clientErrorCount += entry.clientErrorCount;
          existing.totalDurationMs += entry.totalDurationMs;
          existing.maxDurationMs = Math.max(existing.maxDurationMs, entry.maxDurationMs);
        } else {
          merged.routeMap.set(routeKey, { ...entry });
        }
      }
      for (const err of bucket.recentErrors) {
        merged.recentErrors.push(err);
      }
    }
    merged.recentErrors.sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)));
    if (merged.recentErrors.length > maxRecentErrors) {
      merged.recentErrors.length = maxRecentErrors;
    }
    return summarizeBucket(merged);
  }

  return { record, snapshot };
}

export function requestObservabilityMiddleware({ silent = false, metricsCollector = null } = {}) {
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

    res.on('finish', () => {
      const durationMs = Math.round((Number(process.hrtime.bigint() - startNs) / 1e6) * 100) / 100;
      const cleanPath = (req.originalUrl || req.path || '').split('?')[0];

      if (metricsCollector && typeof metricsCollector.record === 'function') {
        metricsCollector.record({
          method: req.method,
          path: cleanPath,
          statusCode: res.statusCode,
          durationMs,
          requestId,
          tenantId: req.tenantId ?? req.user?.tenantId ?? null,
        });
      }

      if (!silent) {
        logEvent('info', 'HTTP request completed', {
          requestId,
          method: req.method,
          path: cleanPath,
          statusCode: res.statusCode,
          durationMs,
        });
      }
    });

    next();
  };
}
