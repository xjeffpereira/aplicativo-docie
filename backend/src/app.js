import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express from 'express';
import { env } from './config/env.js';
import { createAdminRouter } from './routes/adminRoutes.js';
import { createPublicRouter } from './routes/publicRoutes.js';
import {
  ingestChannelEvent,
  normalizeProvider,
  syncAllEnabledChannels,
} from './services/channels/channelSyncService.js';
import { verifyIfoodSignature } from './services/channels/ifoodAdapter.js';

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
  const uploadsDir = options.uploadsDir || DEFAULT_UPLOADS_DIR;
  const disableLocalUploads = Boolean(options.disableLocalUploads);
  if (!disableLocalUploads) {
    try {
      fs.mkdirSync(uploadsDir, { recursive: true });
    } catch {
      // Ignore read-only/serverless disk errors; uploaded_images are persisted in PostgreSQL
    }
  }

  const rawCors = options.corsOrigin || env.corsOrigin || '*';
  const corsOrigin =
    typeof rawCors === 'string' && rawCors.includes(',')
      ? rawCors.split(',').map((o) => o.trim()).filter(Boolean)
      : rawCors;

  app.use(
    cors({
      origin: corsOrigin,
      credentials: corsOrigin !== '*',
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

  if (!disableLocalUploads) {
    app.use('/api/uploads', express.static(uploadsDir));
  }
  app.get('/api/uploads/:filename', async (req, res, next) => {
    try {
      const filename = path.basename(req.params.filename || '');
      const { rows } = await db.query(
        `SELECT mime_type, data FROM uploaded_images WHERE filename = $1 LIMIT 1`,
        [filename]
      );
      if (rows.length === 0) {
        return res.status(404).json({ error: 'Imagem não encontrada.' });
      }
      res.setHeader('Content-Type', rows[0].mime_type);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      return res.send(rows[0].data);
    } catch (err) {
      next(err);
    }
  });
  app.post('/api/webhooks/:provider', async (req, res, next) => {
    try {
      const provider = normalizeProvider(req.params.provider);
      const { rows } = await db.query(
        `SELECT * FROM channel_integrations WHERE provider = $1 LIMIT 1`,
        [provider]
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
        });
      }

      if (integration.webhook_secret) {
        if (provider === 'IFOOD') {
          const sig = req.get('x-ifood-signature');
          if (!verifyIfoodSignature(req.rawBody, sig, integration.webhook_secret)) {
            return res.status(401).json({ error: 'Assinatura de webhook inválida.' });
          }
        } else {
          const provided = req.get('x-webhook-secret') || '';
          if (!timingSafeEqualStr(provided, integration.webhook_secret)) {
            return res.status(401).json({ error: 'Segredo de webhook inválido.' });
          }
        }
      }

      const body = req.body || {};
      const result = await ingestChannelEvent(db, {
        provider,
        externalEventId: body.id || body.eventId || body.event_id,
        externalOrderId: body.orderId || body.order_id || body.externalOrderId,
        eventType: body.code || body.fullCode || body.eventType || body.event_type || 'PLACED',
        sourceMode: 'WEBHOOK',
        payload: body.payload || body,
      });

      res.status(202).json({ accepted: true, ...result });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/internal/channels/sync', async (req, res, next) => {
    try {
      const expected = process.env.CHANNEL_SYNC_SECRET;
      const provided = req.get('x-sync-secret');
      if (!expected || !timingSafeEqualStr(provided, expected)) {
        return res.status(403).json({ error: 'Não autorizado para sincronização interna.' });
      }
      const results = await syncAllEnabledChannels(db, options.fetcher || globalThis.fetch);
      res.json({ ok: true, results });
    } catch (err) {
      next(err);
    }
  });

  app.use('/api', createPublicRouter(db));
  app.use('/api/admin', createAdminRouter(db, { ...options, uploadsDir }));

  app.use((err, _req, res, _next) => {
    const status = err.status || 500;
    res.status(status).json({
      error: err.message || 'Erro interno do servidor.',
    });
  });

  return app;
}
