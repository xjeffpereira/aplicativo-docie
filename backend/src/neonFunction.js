import { attachDatabasePool } from '@neon/functions';
import { createApp } from './app.js';
import { createPool } from './db/pool.js';
import { createWebHandler } from './webHandler.js';

export { createWebHandler };

let cachedHandler = null;

export default {
  async fetch(request) {
    if (!cachedHandler) {
      const pool = createPool(process.env.DATABASE_URL, { max: 5 });
      attachDatabasePool(pool);
      const app = createApp(pool, { uploadsDir: '/tmp/docie-uploads' });
      cachedHandler = createWebHandler(app);
    }
    return cachedHandler(request);
  },
};
