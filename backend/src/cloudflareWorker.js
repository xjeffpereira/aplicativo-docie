import { Pool, types } from '@neondatabase/serverless';
import { createApp } from './app.js';
import { createWebHandler } from './webHandler.js';

// Return NUMERIC (OID 1700) as JavaScript float numbers for cleaner JSON responses
types.setTypeParser(1700, (value) => (value === null ? null : Number.parseFloat(value)));

const FORWARDED_ENV_KEYS = [
  'DATABASE_URL',
  'JWT_SECRET',
  'CORS_ORIGIN',
  'CHANNEL_SYNC_SECRET',
  'ADMIN_EMAIL',
  'ADMIN_PASSWORD',
  'AUTO_PRICE_CHECK_MINUTES',
];

function syncProcessEnv(cfEnv) {
  if (!cfEnv || typeof cfEnv !== 'object') return;
  for (const key of FORWARDED_ENV_KEYS) {
    const val = cfEnv[key];
    if (typeof val === 'string' && val.length > 0) {
      process.env[key] = val;
    }
  }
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

    syncProcessEnv(cfEnv);

    if (!cfEnv?.DATABASE_URL) {
      return new Response(
        JSON.stringify({ error: 'DATABASE_URL não configurada no Cloudflare Worker.' }),
        {
          status: 500,
          headers: { 'content-type': 'application/json; charset=utf-8' },
        }
      );
    }

    const pool = new Pool({
      connectionString: cfEnv.DATABASE_URL,
      max: 1,
    });

    try {
      const app = createApp(pool, {
        disableLocalUploads: true,
        uploadsDir: '/tmp/docie-uploads',
        corsOrigin: cfEnv.CORS_ORIGIN || url.origin,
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
