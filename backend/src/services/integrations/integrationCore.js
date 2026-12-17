import { logEvent } from '../../middleware/observabilityMiddleware.js';

const MAX_MEMORY_CACHE_ENTRIES = 500;
const memoryCache = new Map();
let cacheWriteCounter = 0;

const BREAKER_FAILURE_THRESHOLD = 5;
const BREAKER_COOLDOWN_MS = 30000;
const circuitBreakers = new Map();

const SENSITIVE_META_KEYS = new Set([
  'api_key',
  'apikey',
  'secret',
  'token',
  'authorization',
  'to',
  'email',
  'street',
  'address',
  'logradouro',
  'customer_email',
  'customer_phone',
  'signature',
]);

export const IMAGE_STORAGE_COMPARISON = Object.freeze({
  recommendedDefault: 'LOCAL_PG',
  optionalExternal: 'CLOUDINARY',
  scaleAlternative: 'S3_OR_CLOUDFLARE_R2',
  options: Object.freeze([
    {
      id: 'LOCAL_PG',
      name: 'PostgreSQL + Disco Local (Padrão)',
      freeQuota: 'Incluso no banco PostgreSQL existente (sem conta externa)',
      pros: 'Custo zero adicional, zero latência de setup e compatível com Vercel/Neon/Render/Docker.',
      cons: 'Consome espaço em banco e não aplica redimensionamento/CDN automática por URL.',
    },
    {
      id: 'CLOUDINARY',
      name: 'Cloudinary (Upload Assinado Backend)',
      freeQuota: '25 créditos/mês (1 crédito = 1.000 transformações OU 1 GB armazenamento OU 1 GB banda)',
      pros: 'CDN global, otimização automática (WebP/AVIF) e transformações sob demanda.',
      cons: 'Créditos compartilhados entre banda, storage e transformações; exige plano pago ao exceder 25 créditos.',
    },
    {
      id: 'R2_S3',
      name: 'Cloudflare R2 / Storage S3-compatível (Alternativa Futura)',
      freeQuota: '10 GB/mês gratuitos no R2 com tarifa de egresso zero (sem transformações nativas de imagem)',
      pros: 'Melhor custo para alto tráfego de leitura por não cobrar largura de banda de saída.',
      cons: 'Exige assinatura SigV4/SDK S3 e pipeline separado caso precise gerar thumbnails.',
    },
  ]),
});

export function maskEmailForLog(email) {
  const clean = String(email || '').trim().toLowerCase();
  const atIdx = clean.indexOf('@');
  if (atIdx <= 0) return '[REDACTED_EMAIL]';
  const local = clean.slice(0, atIdx);
  const domain = clean.slice(atIdx + 1);
  return `${local.slice(0, 1)}***@${domain}`;
}

export function maskCepForLog(cep) {
  const digits = String(cep || '').replace(/\D/g, '');
  if (digits.length !== 8) return '00000-***';
  return `${digits.slice(0, 5)}-***`;
}

export function sanitizeIntegrationMeta(value, depth = 0) {
  if (depth > 4) return '[TRUNCATED]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return value
      .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
      .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[REDACTED_EMAIL]')
      .slice(0, 200);
  }
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => sanitizeIntegrationMeta(item, depth + 1));
  }

  const out = {};
  for (const [key, val] of Object.entries(value)) {
    const lower = String(key).toLowerCase();
    if (
      SENSITIVE_META_KEYS.has(lower) ||
      lower.includes('secret') ||
      lower.includes('token') ||
      lower.includes('password') ||
      lower.includes('apikey')
    ) {
      out[key] = '[REDACTED]';
    } else {
      out[key] = sanitizeIntegrationMeta(val, depth + 1);
    }
  }
  return out;
}

export function clearMemoryIntegrationCache() {
  memoryCache.clear();
}

function getOrCreateBreaker(provider) {
  const key = String(provider || 'DEFAULT').toUpperCase();
  if (!circuitBreakers.has(key)) {
    circuitBreakers.set(key, {
      failures: 0,
      openedUntil: 0,
      lastErrorCode: null,
      halfOpenProbeInFlight: false,
    });
  }
  return circuitBreakers.get(key);
}

export function getCircuitBreakerState(provider) {
  const b = getOrCreateBreaker(provider);
  const now = Date.now();
  if (b.openedUntil > now) {
    return { state: 'OPEN', failures: b.failures, reopenInMs: b.openedUntil - now, lastErrorCode: b.lastErrorCode };
  }
  if (b.openedUntil > 0 && b.openedUntil <= now) {
    return { state: 'HALF_OPEN', failures: b.failures, reopenInMs: 0, lastErrorCode: b.lastErrorCode };
  }
  return { state: 'CLOSED', failures: b.failures, reopenInMs: 0, lastErrorCode: b.lastErrorCode };
}

export function resetCircuitBreakers() {
  circuitBreakers.clear();
}

export async function getCachedIntegrationValue(db, cacheKey) {
  const now = Date.now();
  const mem = memoryCache.get(cacheKey);
  if (mem) {
    if (mem.expiresAtMs > now) {
      // Refresh LRU insertion order
      memoryCache.delete(cacheKey);
      memoryCache.set(cacheKey, mem);
      return mem.value;
    }
    memoryCache.delete(cacheKey);
  }

  if (!db?.query) return null;
  try {
    const { rows } = await db.query(
      `SELECT payload_json, expires_at
       FROM integration_cache
       WHERE cache_key = $1 AND expires_at > NOW()
       LIMIT 1`,
      [cacheKey]
    );
    if (rows.length === 0) return null;
    const expiresAtMs = new Date(rows[0].expires_at).getTime();
    const val = rows[0].payload_json;
    if (memoryCache.size >= MAX_MEMORY_CACHE_ENTRIES) {
      const oldestKey = memoryCache.keys().next().value;
      if (oldestKey !== undefined) memoryCache.delete(oldestKey);
    }
    memoryCache.set(cacheKey, { value: val, expiresAtMs });
    return val;
  } catch {
    return null;
  }
}

export async function setCachedIntegrationValue(
  db,
  { cacheKey, provider, value, ttlSeconds = 3600 }
) {
  const ttl = Math.max(60, Number(ttlSeconds) || 3600);
  const expiresAt = new Date(Date.now() + ttl * 1000);
  if (memoryCache.size >= MAX_MEMORY_CACHE_ENTRIES) {
    const oldestKey = memoryCache.keys().next().value;
    if (oldestKey !== undefined) memoryCache.delete(oldestKey);
  }
  memoryCache.set(cacheKey, { value, expiresAtMs: expiresAt.getTime() });

  if (!db?.query) return;
  try {
    await db.query(
      `INSERT INTO integration_cache (cache_key, provider, payload_json, expires_at, updated_at)
       VALUES ($1, $2, $3::jsonb, $4, NOW())
       ON CONFLICT (cache_key) DO UPDATE SET
         provider = EXCLUDED.provider,
         payload_json = EXCLUDED.payload_json,
         expires_at = EXCLUDED.expires_at,
         updated_at = NOW()`,
      [cacheKey, String(provider || 'SYSTEM').toUpperCase(), JSON.stringify(value), expiresAt.toISOString()]
    );
    cacheWriteCounter = (cacheWriteCounter + 1) % 20;
    if (cacheWriteCounter === 0) {
      db.query(`DELETE FROM integration_cache WHERE expires_at < NOW()`).catch(() => {});
    }
  } catch {
    // Cache persistence failures must never block core business flows
  }
}

function isRetryableStatus(status) {
  return status === 429 || status === 502 || status === 503 || status === 504;
}

/**
 * Execute external HTTP call with timeout, bounded retries on transient faults, and circuit breaker protection.
 */
export async function fetchWithPolicy(
  url,
  init = {},
  {
    provider = 'EXTERNAL',
    timeoutMs = 4500,
    maxRetries = 1,
    retryDelayMs = 180,
    fetcher = globalThis.fetch,
  } = {}
) {
  const breaker = getOrCreateBreaker(provider);
  const now = Date.now();
  if (breaker.openedUntil > now) {
    const err = new Error(`Circuito aberto temporariamente para ${provider}.`);
    err.code = 'CIRCUIT_OPEN';
    err.status = 503;
    throw err;
  }

  const isHalfOpenProbe = breaker.openedUntil > 0 && breaker.openedUntil <= now;
  if (isHalfOpenProbe) {
    if (breaker.halfOpenProbeInFlight) {
      const err = new Error(`Sonda em andamento para ${provider}.`);
      err.code = 'CIRCUIT_OPEN';
      err.status = 503;
      throw err;
    }
    breaker.halfOpenProbeInFlight = true;
  }

  const totalAttempts = 1 + Math.min(3, Math.max(0, Number(maxRetries) || 0));
  const startNs = process.hrtime.bigint();
  let lastErr = null;

  try {
    for (let attempt = 1; attempt <= totalAttempts; attempt += 1) {
      try {
        const res = await fetcher(url, {
          ...init,
          signal: init.signal || AbortSignal.timeout(Math.max(500, Number(timeoutMs) || 4500)),
        });
        const text = typeof res.text === 'function' ? await res.text() : '';
        let json = null;
        if (text) {
          try {
            json = JSON.parse(text);
          } catch {
            json = null;
          }
        }

        if (res.ok || !isRetryableStatus(res.status)) {
          // Non-transient client responses (e.g. 400/404) confirm provider reachability; reset breaker
          breaker.failures = 0;
          breaker.openedUntil = 0;
          breaker.lastErrorCode = null;
          const durationMs = Math.round(Number(process.hrtime.bigint() - startNs) / 1e6);
          return {
            ok: Boolean(res.ok),
            status: res.status,
            json,
            text,
            attempts: attempt,
            durationMs,
          };
        }

        lastErr = new Error(`HTTP ${res.status} de ${provider}`);
        lastErr.code = `HTTP_${res.status}`;
        lastErr.httpStatus = res.status;
        lastErr.responseJson = json;
      } catch (err) {
        lastErr = err;
        if (!lastErr.code) {
          lastErr.code = err?.name === 'TimeoutError' || err?.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK_ERROR';
        }
      }

      if (attempt < totalAttempts) {
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs * attempt));
      }
    }

    breaker.failures += 1;
    breaker.lastErrorCode = lastErr?.code || 'EXTERNAL_ERROR';
    if (breaker.failures >= BREAKER_FAILURE_THRESHOLD) {
      breaker.openedUntil = Date.now() + BREAKER_COOLDOWN_MS;
    }

    const durationMs = Math.round(Number(process.hrtime.bigint() - startNs) / 1e6);
    const error = new Error(lastErr?.message || `Falha ao consultar ${provider}`);
    error.code = lastErr?.code || 'EXTERNAL_ERROR';
    error.httpStatus = lastErr?.httpStatus || 502;
    error.durationMs = durationMs;
    error.attempts = totalAttempts;
    throw error;
  } finally {
    if (isHalfOpenProbe) {
      breaker.halfOpenProbeInFlight = false;
    }
  }
}

export async function recordExternalIntegrationLog(
  db,
  {
    tenantId = 1,
    provider,
    operation,
    status,
    httpStatus = null,
    durationMs = 0,
    cacheHit = false,
    errorCode = null,
    meta = {},
  }
) {
  const cleanProvider = String(provider || 'SYSTEM').toUpperCase();
  const cleanStatus = String(status || 'SUCCESS').toUpperCase();
  const cleanMeta = sanitizeIntegrationMeta(meta || {});

  if (['FAILED', 'QUOTA_BLOCKED', 'CIRCUIT_OPEN'].includes(cleanStatus)) {
    logEvent('warn', 'External integration issue', {
      tenantId,
      provider: cleanProvider,
      operation,
      status: cleanStatus,
      httpStatus,
      errorCode,
      meta: cleanMeta,
    });
  }

  if (!db?.query) return;
  try {
    await db.query(
      `INSERT INTO external_integration_logs (
        tenant_id, provider, operation, status, http_status,
        duration_ms, cache_hit, error_code, sanitized_meta_json
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
      [
        tenantId,
        cleanProvider,
        String(operation || 'CALL').slice(0, 60),
        cleanStatus,
        httpStatus,
        Math.max(0, Math.round(Number(durationMs) || 0)),
        Boolean(cacheHit),
        errorCode ? String(errorCode).slice(0, 80) : null,
        JSON.stringify(cleanMeta),
      ]
    );
  } catch {
    // Audit logging failures should never interrupt application workflows
  }
}

export async function getExternalIntegrationMetrics(
  db,
  tenantId = 1,
  { config = {}, windowHours = 24 } = {}
) {
  const hours = Math.min(168, Math.max(1, Number(windowHours) || 24));
  const [aggRes, quotaRes, logsRes] = await Promise.all([
    db.query(
      `SELECT provider,
              COUNT(*)::int AS total_calls,
              COUNT(*) FILTER (WHERE status = 'SUCCESS')::int AS live_calls,
              COUNT(*) FILTER (WHERE cache_hit = TRUE OR status = 'CACHE_HIT')::int AS cache_hits,
              COUNT(*) FILTER (WHERE status IN ('FALLBACK', 'CIRCUIT_OPEN'))::int AS fallbacks,
              COUNT(*) FILTER (WHERE status = 'FAILED')::int AS failures,
              COALESCE(ROUND(AVG(duration_ms))::int, 0) AS avg_duration_ms
       FROM external_integration_logs
       WHERE tenant_id = $1
         AND created_at >= NOW() - ($2 || ' hours')::interval
       GROUP BY provider`,
      [tenantId, hours]
    ),
    db.query(
      `SELECT
         COUNT(*) FILTER (
           WHERE tenant_id = $1
             AND status = 'SUCCESS'
             AND created_at >= date_trunc('day', NOW() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
         )::int AS tenant_daily_used,
         COUNT(*) FILTER (
           WHERE tenant_id = $1
             AND status = 'SUCCESS'
             AND created_at >= date_trunc('month', NOW() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
         )::int AS tenant_monthly_used,
         COUNT(*) FILTER (
           WHERE status = 'SUCCESS'
             AND created_at >= date_trunc('day', NOW() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
         )::int AS account_daily_used,
         COUNT(*) FILTER (
           WHERE status = 'SUCCESS'
             AND created_at >= date_trunc('month', NOW() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
         )::int AS account_monthly_used
       FROM external_integration_logs
       WHERE provider = 'RESEND'`,
      [tenantId]
    ),
    db.query(
      `SELECT id, provider, operation, status, http_status, duration_ms, cache_hit, error_code, sanitized_meta_json, created_at
       FROM external_integration_logs
       WHERE tenant_id = $1
       ORDER BY created_at DESC, id DESC
       LIMIT 30`,
      [tenantId]
    ),
  ]);

  const statsByProvider = new Map();
  for (const row of aggRes.rows) {
    const total = Number(row.total_calls || 0);
    const cacheHits = Number(row.cache_hits || 0);
    statsByProvider.set(row.provider, {
      totalCalls: total,
      liveCalls: Number(row.live_calls || 0),
      cacheHits,
      cacheHitRatePct: total > 0 ? Math.round((cacheHits / total) * 100) : 0,
      fallbacks: Number(row.fallbacks || 0),
      failures: Number(row.failures || 0),
      avgDurationMs: Number(row.avg_duration_ms || 0),
    });
  }

  const emptyMetrics = {
    totalCalls: 0,
    liveCalls: 0,
    cacheHits: 0,
    cacheHitRatePct: 0,
    fallbacks: 0,
    failures: 0,
    avgDurationMs: 0,
  };

  const activeImageProvider = config.imageStorageProvider || 'LOCAL_PG';
  const cloudinaryConfigured = Boolean(
    config.cloudinaryCloudName && config.cloudinaryApiKey && config.cloudinaryApiSecret
  );
  const resendConfigured = Boolean(config.resendApiKey && config.emailFrom);
  const quotaRow = quotaRes.rows[0] || {
    tenant_daily_used: 0,
    tenant_monthly_used: 0,
    account_daily_used: 0,
    account_monthly_used: 0,
  };
  const dailyLimit = Number(config.resendDailyQuotaLimit || 100);
  const monthlyLimit = Number(config.resendMonthlyQuotaLimit || 3000);
  const accountDailyUsed = Number(quotaRow.account_daily_used || 0);
  const accountMonthlyUsed = Number(quotaRow.account_monthly_used || 0);

  return {
    windowHours: hours,
    services: {
      postalCode: {
        provider: config.postalCodeProvider || 'VIACEP',
        configured: true,
        circuitState: getCircuitBreakerState('VIACEP').state,
        metrics: statsByProvider.get('VIACEP') || emptyMetrics,
        termsSummary: 'Gratuito sob demanda com cache; proibido uso em massa / varredura automática.',
      },
      location: {
        provider: config.locationProvider || 'IBGE',
        configured: true,
        circuitState: getCircuitBreakerState('IBGE').state,
        metrics: statsByProvider.get('IBGE') || emptyMetrics,
        termsSummary: 'API pública IBGE Localidades com cache longo de municípios (30 dias).',
      },
      email: {
        provider: config.emailProvider || 'RESEND',
        configured: resendConfigured,
        fromConfigured: Boolean(config.emailFrom),
        circuitState: getCircuitBreakerState('RESEND').state,
        metrics: statsByProvider.get('RESEND') || emptyMetrics,
        quota: {
          dailyUsed: Number(quotaRow.tenant_daily_used || 0),
          dailyLimit,
          monthlyUsed: Number(quotaRow.tenant_monthly_used || 0),
          monthlyLimit,
          accountQuotaReached: accountDailyUsed >= dailyLimit || accountMonthlyUsed >= monthlyLimit,
        },
        termsSummary: 'Cota gratuita Resend observada: 100 e-mails/dia UTC e 3.000/mês.',
      },
      imageStorage: {
        activeProvider: activeImageProvider,
        configured: activeImageProvider === 'CLOUDINARY' ? cloudinaryConfigured : true,
        fallbackLocalEnabled: config.imageStorageFallbackLocal !== false,
        circuitState:
          activeImageProvider === 'CLOUDINARY' ? getCircuitBreakerState('CLOUDINARY').state : 'CLOSED',
        metrics:
          activeImageProvider === 'CLOUDINARY'
            ? statsByProvider.get('CLOUDINARY') || emptyMetrics
            : statsByProvider.get('LOCAL_PG') || emptyMetrics,
        comparison: IMAGE_STORAGE_COMPARISON,
      },
    },
    mapsPolicy: {
      enabled: false,
      reason:
        'Mapas públicos (OSM/Nominatim) desativados conforme diretriz arquitetural: sem autocomplete Nominatim e sem dependência de tiles gratuitos sem SLA.',
    },
    recentLogs: logsRes.rows,
  };
}
