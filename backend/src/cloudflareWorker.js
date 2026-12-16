import { Pool, types } from '@neondatabase/serverless';
import { createApp } from './app.js';
import { validateEnv } from './config/env.js';
import { logEvent } from './middleware/observabilityMiddleware.js';
import { createRateLimiter } from './middleware/securityMiddleware.js';
import { createWebHandler } from './webHandler.js';

// Return NUMERIC (OID 1700) as JavaScript float numbers for cleaner JSON responses
types.setTypeParser(1700, (value) => (value === null ? null : Number.parseFloat(value)));

let cachedWorkerRateLimiters = null;

function getWorkerRateLimiters(config) {
  if (!cachedWorkerRateLimiters) {
    cachedWorkerRateLimiters = {
      login: createRateLimiter({
        windowMs: 15 * 60 * 1000,
        max: config.rateLimitLoginMax ?? 10,
        keyPrefix: 'login',
        message: 'Muitas tentativas de login. Aguarde alguns minutos.',
        trustCloudflare: true,
      }),
      orders: createRateLimiter({
        windowMs: 60 * 1000,
        max: config.rateLimitOrdersMax ?? 20,
        keyPrefix: 'orders',
        message: 'Limite de criação de pedidos excedido. Tente novamente em instantes.',
        trustCloudflare: true,
      }),
      track: createRateLimiter({
        windowMs: 60 * 1000,
        max: config.rateLimitTrackMax ?? 30,
        keyPrefix: 'track',
        message: 'Muitas consultas de rastreio. Tente novamente em instantes.',
        trustCloudflare: true,
      }),
      coupons: createRateLimiter({
        windowMs: 60 * 1000,
        max: 30,
        keyPrefix: 'coupons',
        message: 'Muitas validações de cupom. Tente novamente em instantes.',
        trustCloudflare: true,
      }),
    };
  }
  return cachedWorkerRateLimiters;
}

export default {
  async fetch(request, cfEnv, ctx) {
    const url = new URL(request.url);
    const isApiRequest = url.pathname === '/api' || url.pathname.startsWith('/api/');

    if (!isApiRequest) {
      if (cfEnv?.ASSETS) {
        return cfEnv.ASSETS.fetch(request);
      }
      return new Response('Not Found', { status: 404 });
    }

    let config;
    try {
      config = validateEnv({
        ...(cfEnv && typeof cfEnv === 'object' ? cfEnv : {}),
        NODE_ENV: cfEnv?.NODE_ENV || 'production',
        CORS_ORIGIN: cfEnv?.CORS_ORIGIN || url.origin,
      });
    } catch (err) {
      logEvent('error', 'Configuração inválida no Cloudflare Worker', { error: err.message });
      return new Response(
        JSON.stringify({
          error: 'Serviço indisponível por erro de configuração.',
          code: 'CONFIG_ERROR',
        }),
        {
          status: 500,
          headers: { 'content-type': 'application/json; charset=utf-8' },
        }
      );
    }

    const pool = new Pool({
      connectionString: config.databaseUrl,
      max: 1,
    });

    try {
      const app = createApp(pool, {
        config,
        disableLocalUploads: true,
        uploadsDir: '/tmp/docie-uploads',
        corsOrigin: config.corsOrigin || url.origin,
        trustCloudflare: true,
        rateLimiters: getWorkerRateLimiters(config),
      });
      const handler = createWebHandler(app);
      return await handler(request);
    } finally {
      const cleanup = pool.end().catch(() => {});
      if (ctx && typeof ctx.waitUntil === 'function') {
        ctx.waitUntil(cleanup);
      } else {
        await cleanup;
      }
    }
  },
};
