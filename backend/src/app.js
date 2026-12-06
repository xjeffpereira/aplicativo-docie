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
  try {
    fs.mkdirSync(uploadsDir, { recursive: true });
  } catch {
    // Ignore read-only/serverless disk errors; uploaded_images are persisted in PostgreSQL
  }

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
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      return res.send(rows[0].data);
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
