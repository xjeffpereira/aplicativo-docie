import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express from 'express';
import { validateEnv } from './config/env.js';
import {
  createMetricsCollector,
  logEvent,
  requestObservabilityMiddleware,
} from './middleware/observabilityMiddleware.js';
import { createRateLimiter, securityHeadersMiddleware } from './middleware/securityMiddleware.js';
import { createAdminRouter } from './routes/adminRoutes.js';
import { createPublicRouter } from './routes/publicRoutes.js';
import {
  ingestChannelEvent,
  normalizeProvider,
  syncAllEnabledChannels,
} from './services/channels/channelSyncService.js';
import { verifyIfoodSignature } from './services/channels/ifoodAdapter.js';
import { processPaymentWebhook } from './services/payments/paymentService.js';
import { createSessionRevocationStore } from './services/sessionRevocationService.js';

function resolveDefaultUploadsDir() {
  try {
    const dirname = path.dirname(fileURLToPath(import.meta.url));
    return path.resolve(dirname, '..', 'uploads');
  } catch {
    return '/tmp/docie-uploads';
  }
}

export const DEFAULT_UPLOADS_DIR = resolveDefaultUploadsDir();

function timingSafeEqualStr(a, b) {
  if (!a || !b) return false;
  const bufA = Buffer.from(String(a), 'utf8');
  const bufB = Buffer.from(String(b), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function createApp(db, options = {}) {
  const app = express();
  app.disable('x-powered-by');

  const config = options.config || validateEnv(process.env);
  app.set('trust proxy', options.trustProxy ?? (config.isProduction ? 1 : false));
  const uploadsDir = options.uploadsDir || DEFAULT_UPLOADS_DIR;
  const disableLocalUploads = Boolean(options.disableLocalUploads);
  if (!disableLocalUploads) {
    try {
      fs.mkdirSync(uploadsDir, { recursive: true });
    } catch {
      // Ignore read-only/serverless disk errors; uploaded_images are persisted in PostgreSQL
    }
  }

  const rawCors = options.corsOrigin || config.corsOrigin || '*';
  const corsOrigin =
    typeof rawCors === 'string' && rawCors.includes(',')
      ? rawCors.split(',').map((o) => o.trim()).filter(Boolean)
      : rawCors;

  const metricsCollector = options.metricsCollector || createMetricsCollector();
  app.locals.metricsCollector = metricsCollector;

  app.use(
    requestObservabilityMiddleware({
      silent: Boolean(options.disableRequestLogs),
      metricsCollector,
    })
  );
  app.use(securityHeadersMiddleware({ isProduction: config.isProduction }));
  app.use(
    cors({
      origin: corsOrigin,
      credentials: corsOrigin !== '*',
      exposedHeaders: ['X-Request-Id', 'X-API-Version', 'X-Idempotent-Replay', 'Content-Disposition'],
    })
  );
  app.use(
    express.json({
      limit: '8mb',
      verify: (req, _res, buf) => {
        req.rawBody = buf;
      },
    })
  );

  const revocationStore = options.revocationStore || createSessionRevocationStore(db);
  const rlConfig = options.rateLimits || {};
  const rlEnabled = rlConfig.enabled !== undefined ? Boolean(rlConfig.enabled) : true;
  const trustCloudflare = Boolean(options.trustCloudflare);
  const rateLimiters = options.rateLimiters || {
    login: createRateLimiter({
      windowMs: rlConfig.login?.windowMs ?? 15 * 60 * 1000,
      max: rlConfig.login?.max ?? config.rateLimitLoginMax ?? 10,
      keyPrefix: 'login',
      message: 'Muitas tentativas de login. Aguarde alguns minutos.',
      enabled: rlEnabled,
      trustCloudflare,
    }),
    orders: createRateLimiter({
      windowMs: rlConfig.orders?.windowMs ?? 60 * 1000,
      max: rlConfig.orders?.max ?? config.rateLimitOrdersMax ?? 20,
      keyPrefix: 'orders',
      message: 'Limite de criação de pedidos excedido. Tente novamente em instantes.',
      enabled: rlEnabled,
      trustCloudflare,
    }),
    track: createRateLimiter({
      windowMs: rlConfig.track?.windowMs ?? 60 * 1000,
      max: rlConfig.track?.max ?? config.rateLimitTrackMax ?? 30,
      keyPrefix: 'track',
      message: 'Muitas consultas de rastreio. Tente novamente em instantes.',
      enabled: rlEnabled,
      trustCloudflare,
    }),
    coupons: createRateLimiter({
      windowMs: rlConfig.coupons?.windowMs ?? 60 * 1000,
      max: rlConfig.coupons?.max ?? 30,
      keyPrefix: 'coupons',
      message: 'Muitas validações de cupom. Tente novamente em instantes.',
      enabled: rlEnabled,
      trustCloudflare,
    }),
    payments: createRateLimiter({
      windowMs: rlConfig.payments?.windowMs ?? 60 * 1000,
      max: rlConfig.payments?.max ?? 20,
      keyPrefix: 'payments',
      message: 'Muitas tentativas de sessão de pagamento. Aguarde instantes.',
      enabled: rlEnabled,
      trustCloudflare,
    }),
    webhooks: createRateLimiter({
      windowMs: rlConfig.webhooks?.windowMs ?? 60 * 1000,
      max: rlConfig.webhooks?.max ?? 120,
      keyPrefix: 'pay_webhooks',
      message: 'Muitas notificações de webhook recebidas.',
      enabled: rlEnabled,
      trustCloudflare,
    }),
    cepLookup: createRateLimiter({
      windowMs: rlConfig.cepLookup?.windowMs ?? 60 * 1000,
      max: rlConfig.cepLookup?.max ?? config.rateLimitCepMax ?? 30,
      keyPrefix: 'cep_lookup',
      message: 'Muitas consultas de CEP realizadas. Aguarde instantes.',
      enabled: rlEnabled,
      trustCloudflare,
    }),
    locations: createRateLimiter({
      windowMs: rlConfig.locations?.windowMs ?? 60 * 1000,
      max: rlConfig.locations?.max ?? 60,
      keyPrefix: 'locations',
      message: 'Muitas consultas de localidades. Aguarde instantes.',
      enabled: rlEnabled,
      trustCloudflare,
    }),
    testEmail: createRateLimiter({
      windowMs: rlConfig.testEmail?.windowMs ?? 60 * 1000,
      max: rlConfig.testEmail?.max ?? 5,
      keyPrefix: 'test_email',
      message: 'Muitos envios de e-mail de teste. Aguarde instantes.',
      enabled: rlEnabled,
      trustCloudflare,
    }),
  };
  const appConfig = options.awaitNotifications
    ? Object.freeze({ ...config, awaitNotifications: true })
    : config;
  const allowedOrigins = Array.isArray(corsOrigin)
    ? corsOrigin
    : corsOrigin === '*'
    ? '*'
    : [corsOrigin];

  const apiRouter = express.Router();

  if (!disableLocalUploads) {
    apiRouter.use('/uploads', express.static(uploadsDir));
  }
  apiRouter.get('/uploads/:filename', async (req, res, next) => {
    try {
      const filename = path.basename(req.params.filename || '');
      const { rows } = await db.query(
        `SELECT mime_type, data FROM uploaded_images WHERE filename = $1 LIMIT 1`,
        [filename]
      );
      if (rows.length === 0) {
        return res.status(404).json({ error: 'Imagem não encontrada.', code: 'NOT_FOUND', requestId: req.requestId });
      }
      res.setHeader('Content-Type', rows[0].mime_type);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      return res.send(rows[0].data);
    } catch (err) {
      next(err);
    }
  });
  apiRouter.post('/webhooks/payments/:provider', rateLimiters.webhooks || ((_req, _res, next) => next()), async (req, res, next) => {
    try {
      const result = await processPaymentWebhook(
        db,
        {
          providerName: req.params.provider,
          headers: req.headers,
          query: req.query,
          body: req.body || {},
        },
        {
          config: appConfig,
          fetcher: options.fetcher || globalThis.fetch,
        }
      );
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  apiRouter.post('/webhooks/:provider', async (req, res, next) => {
    try {
      const provider = normalizeProvider(req.params.provider);
      const defaultTenantId = config.defaultTenantId || 1;
      const body = req.body || {};
      const merchantId = body.merchantId || body.merchant_id || body.payload?.merchantId || null;
      const { rows } = merchantId
        ? await db.query(
            `SELECT * FROM channel_integrations
             WHERE provider = $1 AND merchant_id = $2
             LIMIT 1`,
            [provider, String(merchantId)]
          )
        : await db.query(
            `SELECT * FROM channel_integrations WHERE provider = $1 AND tenant_id = $2 LIMIT 1`,
            [provider, defaultTenantId]
          );
      const integration = rows[0];
      if (!integration || !integration.enabled) {
        return res.status(202).json({ accepted: false, reason: 'Integração desativada.' });
      }
      if (integration.receive_mode === 'POLLING') {
        return res.status(202).json({ accepted: false, reason: 'Canal configurado apenas para polling.' });
      }

      if (!integration.sandbox_mode && !integration.webhook_secret) {
        return res.status(401).json({
          error: 'Segredo de webhook obrigatório em modo de produção.',
          code: 'WEBHOOK_UNAUTHORIZED',
          requestId: req.requestId,
        });
      }

      if (integration.webhook_secret) {
        if (provider === 'IFOOD') {
          const sig = req.get('x-ifood-signature');
          if (!verifyIfoodSignature(req.rawBody, sig, integration.webhook_secret)) {
            return res.status(401).json({
              error: 'Assinatura de webhook inválida.',
              code: 'WEBHOOK_UNAUTHORIZED',
              requestId: req.requestId,
            });
          }
        } else {
          const provided = req.get('x-webhook-secret') || '';
          if (!timingSafeEqualStr(provided, integration.webhook_secret)) {
            return res.status(401).json({
              error: 'Segredo de webhook inválido.',
              code: 'WEBHOOK_UNAUTHORIZED',
              requestId: req.requestId,
            });
          }
        }
      }

      const result = await ingestChannelEvent(db, {
        provider,
        externalEventId: body.id || body.eventId || body.event_id,
        externalOrderId: body.orderId || body.order_id || body.externalOrderId,
        eventType: body.code || body.fullCode || body.eventType || body.event_type || 'PLACED',
        sourceMode: 'WEBHOOK',
        tenantId: integration.tenant_id ?? defaultTenantId,
        payload: body.payload || body,
      });

      res.status(202).json({ accepted: true, ...result });
    } catch (err) {
      next(err);
    }
  });

  apiRouter.post('/internal/channels/sync', async (req, res, next) => {
    try {
      const expected = config.channelSyncSecret || process.env.CHANNEL_SYNC_SECRET;
      const provided = req.get('x-sync-secret');
      if (!expected || !timingSafeEqualStr(provided, expected)) {
        return res.status(403).json({
          error: 'Não autorizado para sincronização interna.',
          code: 'FORBIDDEN',
          requestId: req.requestId,
        });
      }
      const results = await syncAllEnabledChannels(db, options.fetcher || globalThis.fetch);
      res.json({ ok: true, results });
    } catch (err) {
      next(err);
    }
  });

  apiRouter.use(
    createPublicRouter(db, {
      config: appConfig,
      revocationStore,
      rateLimiters,
      allowedOrigins,
      fetcher: options.fetcher || globalThis.fetch,
      metricsCollector,
    })
  );
  apiRouter.use(
    '/admin',
    createAdminRouter(db, {
      ...options,
      config: appConfig,
      rateLimiters,
      uploadsDir,
      revocationStore,
      allowedOrigins,
      metricsCollector,
    })
  );

  app.use(
    '/api/v1',
    (_req, res, next) => {
      res.setHeader('X-API-Version', 'v1');
      next();
    },
    apiRouter
  );
  app.use('/api', apiRouter);

  app.use((err, req, res, _next) => {
    const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 600 ? err.status : 500;
    if (status >= 500) {
      logEvent('error', 'Unhandled API error', {
        requestId: req.requestId,
        method: req.method,
        path: (req.originalUrl || req.path || '').split('?')[0],
        status,
        errorName: err.name,
        errorCode: err.code,
      });
      return res.status(status).json({
        error: 'Erro interno do servidor.',
        code: 'INTERNAL_ERROR',
        requestId: req.requestId,
      });
    }

    return res.status(status).json({
      error: err.message || 'Requisição inválida.',
      code: err.code || 'REQUEST_ERROR',
      ...(err.details ? { details: err.details } : {}),
      requestId: req.requestId,
    });
  });

  return app;
}
