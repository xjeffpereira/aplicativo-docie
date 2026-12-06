import http from 'node:http';
import { Duplex } from 'node:stream';

/**
 * Convert an Express application into a Web-standard fetch(Request) => Promise<Response> handler
 * compatible with serverless runtimes (Cloudflare Workers with nodejs_compat and Neon Functions).
 */
export function createWebHandler(expressApp) {
  return async function fetchHandler(request) {
    const parsedUrl = new URL(request.url);
    const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
    const rawBody = hasBody && request.body ? Buffer.from(await request.arrayBuffer()) : null;

    return new Promise((resolve, reject) => {
      const socket = new Duplex({
        read() {},
        write(_chunk, _encoding, cb) {
          cb();
        },
      });
      socket.remoteAddress = '127.0.0.1';
      socket.encrypted = true;
      socket.setTimeout = () => socket;

      const req = new http.IncomingMessage(socket);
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
      if (!req.socket) {
        try {
          req.socket = socket;
        } catch {
          // workerd exposes IncomingMessage.socket as a read-only getter initialized via constructor
        }
      }
      if (!req.connection) {
        try {
          req.connection = socket;
        } catch {
          // workerd exposes IncomingMessage.connection as a read-only getter
        }
      }

      if (rawBody && rawBody.length > 0) {
        req.push(rawBody);
      }
      req.push(null);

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
