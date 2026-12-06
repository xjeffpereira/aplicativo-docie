import http from 'node:http';
import { Readable } from 'node:stream';
import { attachDatabasePool } from '@neon/functions';
import { createApp } from './app.js';
import { createPool } from './db/pool.js';

/**
 * Convert an Express application into a Web-standard fetch(Request) => Promise<Response> handler
 * compatible with Neon Functions (Node.js 24).
 */
export function createWebHandler(expressApp) {
  return async function fetchHandler(request) {
    const parsedUrl = new URL(request.url);
    const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
    const rawBody = hasBody && request.body ? Buffer.from(await request.arrayBuffer()) : null;

    return new Promise((resolve, reject) => {
      const req = new Readable({
        read() {
          if (rawBody && rawBody.length > 0) {
            this.push(rawBody);
          }
          this.push(null);
        },
      });

      req.url = `${parsedUrl.pathname}${parsedUrl.search}`;
      req.originalUrl = req.url;
      req.method = request.method;
      const headersObj = Object.fromEntries(request.headers.entries());
      if (rawBody && rawBody.length > 0) {
        delete headersObj['transfer-encoding'];
        headersObj['content-length'] = String(rawBody.length);
      }
      req.headers = headersObj;
      req.httpVersion = '1.1';
      req.httpVersionMajor = 1;
      req.httpVersionMinor = 1;
      req.socket = { remoteAddress: '127.0.0.1', encrypted: true };
      req.connection = req.socket;

      const res = new http.ServerResponse(req);
      const chunks = [];
      let settled = false;
      let explicitStatus;

      res.writeHead = (status, statusMessageOrHeaders, maybeHeaders) => {
        explicitStatus = status;
        const hdrs =
          typeof statusMessageOrHeaders === 'object' && statusMessageOrHeaders !== null
            ? statusMessageOrHeaders
            : maybeHeaders;
        if (hdrs && typeof hdrs === 'object') {
          for (const [k, v] of Object.entries(hdrs)) {
            if (v !== undefined) {
              res.setHeader(k, v);
            }
          }
        }
        return res;
      };

      res.write = (chunk, encoding, cb) => {
        if (typeof encoding === 'function') {
          cb = encoding;
          encoding = undefined;
        }
        if (chunk !== undefined && chunk !== null) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding || 'utf8'));
        }
        if (typeof cb === 'function') cb();
        return true;
      };

      res.end = (chunk, encoding, cb) => {
        if (typeof chunk === 'function') {
          cb = chunk;
          chunk = undefined;
        } else if (typeof encoding === 'function') {
          cb = encoding;
          encoding = undefined;
        }
        if (chunk !== undefined && chunk !== null) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding || 'utf8'));
        }
        if (typeof cb === 'function') cb();

        if (!settled) {
          settled = true;
          const status = explicitStatus || res.statusCode || 200;
          const headers = new Headers();
          const nodeHeaders = res.getHeaders();
          for (const [k, v] of Object.entries(nodeHeaders)) {
            if (v === undefined) continue;
            if (Array.isArray(v)) {
              for (const item of v) headers.append(k, String(item));
            } else {
              headers.set(k, String(v));
            }
          }
          const noBodyStatus = status === 204 || status === 304 || request.method === 'HEAD';
          const body = noBodyStatus ? null : Buffer.concat(chunks);
          resolve(new Response(body, { status, headers }));
        }
        return res;
      };

      expressApp(req, res, (err) => {
        if (err) {
          if (!settled) {
            settled = true;
            reject(err);
          }
          return;
        }
        if (!settled) {
          res.statusCode = 404;
          res.end('Not Found');
        }
      });
    });
  };
}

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
