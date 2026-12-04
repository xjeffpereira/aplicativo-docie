import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express from 'express';
import { env } from './config/env.js';
import { createAdminRouter } from './routes/adminRoutes.js';
import { createPublicRouter } from './routes/publicRoutes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_UPLOADS_DIR = path.resolve(__dirname, '..', 'uploads');

export function createApp(db, options = {}) {
  const app = express();
  const uploadsDir = options.uploadsDir || DEFAULT_UPLOADS_DIR;
  fs.mkdirSync(uploadsDir, { recursive: true });

  const rawCors = options.corsOrigin || env.corsOrigin || '*';
  const corsOrigin =
    typeof rawCors === 'string' && rawCors.includes(',')
      ? rawCors.split(',').map((o) => o.trim()).filter(Boolean)
      : rawCors;

  app.use(
    cors({
      origin: corsOrigin,
      credentials: true,
    })
  );
  app.use(express.json({ limit: '8mb' }));

  app.use('/api/uploads', express.static(uploadsDir));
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
