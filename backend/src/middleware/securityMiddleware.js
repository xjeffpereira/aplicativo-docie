export function securityHeadersMiddleware({ isProduction = false } = {}) {
  return function securityHeaders(req, res, next) {
    res.removeHeader('X-Powered-By');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('X-DNS-Prefetch-Control', 'off');

    const reqPath = req.path || '';
    if (!reqPath.includes('/uploads')) {
      res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    }

    if (isProduction) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }

    next();
  };
}

function getClientIp(req, { trustCloudflare = false } = {}) {
  if (trustCloudflare) {
    const cfIp = req.headers?.['cf-connecting-ip'];
    if (typeof cfIp === 'string' && cfIp.trim()) {
      return cfIp.trim();
    }
  }
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

export function createRateLimiter({
  windowMs = 60 * 1000,
  max = 30,
  keyPrefix = 'rl',
  message = 'Muitas requisições. Tente novamente em instantes.',
  enabled = true,
  trustCloudflare = false,
  maxEntries = 10000,
} = {}) {
  const buckets = new Map();

  function prune(now) {
    for (const [key, entry] of buckets.entries()) {
      if (entry.resetAt <= now) {
        buckets.delete(key);
      }
    }
  }

  function middleware(req, res, next) {
    if (!enabled) return next();

    const now = Date.now();
    if (buckets.size > 1000) {
      prune(now);
    }

    const key = `${keyPrefix}:${getClientIp(req, { trustCloudflare })}`;
    let entry = buckets.get(key);
    if (!entry || entry.resetAt <= now) {
      if (buckets.size >= maxEntries) {
        prune(now);
        while (buckets.size >= maxEntries) {
          const oldestKey = buckets.keys().next().value;
          if (oldestKey === undefined) break;
          buckets.delete(oldestKey);
        }
      }
      entry = { count: 0, resetAt: now + windowMs };
      buckets.set(key, entry);
    }

    entry.count += 1;
    const remaining = Math.max(0, max - entry.count);
    const resetSeconds = Math.ceil(entry.resetAt / 1000);

    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Reset', String(resetSeconds));

    if (entry.count > max) {
      const retryAfter = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      return res.status(429).json({
        error: message,
        code: 'RATE_LIMIT_EXCEEDED',
        requestId: req.requestId,
      });
    }

    return next();
  }

  middleware.reset = () => buckets.clear();
  return middleware;
}
