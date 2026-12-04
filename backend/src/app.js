import cors from 'cors';
import express from 'express';
import { env } from './config/env.js';
import { createAdminRouter } from './routes/adminRoutes.js';
import { createPublicRouter } from './routes/publicRoutes.js';

export function createApp(db, options = {}) {
  const app = express();

  app.use(
    cors({
      origin: options.corsOrigin || env.corsOrigin || '*',
      credentials: true,
    })
  );
  app.use(express.json({ limit: '2mb' }));

  app.use('/api', createPublicRouter(db));
  app.use('/api/admin', createAdminRouter(db, options));

  app.use((err, _req, res, _next) => {
    const status = err.status || 500;
    res.status(status).json({
      error: err.message || 'Erro interno do servidor.',
    });
  });

  return app;
}
