import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  IMAGE_STORAGE_COMPARISON,
  fetchWithPolicy,
  recordExternalIntegrationLog,
} from './integrationCore.js';

export { IMAGE_STORAGE_COMPARISON };

const EXT_BY_MIME = Object.freeze({
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
});

export function hasValidImageMagicBytes(mime, buffer) {
  if (!Buffer.isBuffer(buffer)) return false;
  const cleanMime = String(mime || '').toLowerCase();
  if (cleanMime === 'image/png') {
    return (
      buffer.length >= 8 &&
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47 &&
      buffer[4] === 0x0d &&
      buffer[5] === 0x0a &&
      buffer[6] === 0x1a &&
      buffer[7] === 0x0a
    );
  }
  if (cleanMime === 'image/jpeg' || cleanMime === 'image/jpg') {
    return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (cleanMime === 'image/gif') {
    if (buffer.length < 6) return false;
    const hdr = buffer.subarray(0, 6).toString('ascii');
    return hdr === 'GIF87a' || hdr === 'GIF89a';
  }
  if (cleanMime === 'image/webp') {
    if (buffer.length < 12) return false;
    return (
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  return false;
}

export function sanitizeCloudinaryFolder(rawFolder) {
  const cleaned = String(rawFolder || '')
    .replace(/\.\./g, '')
    .replace(/[^A-Za-z0-9/_-]/g, '')
    .replace(/^\/+|\/+$/g, '')
    .slice(0, 120);
  return cleaned || 'docie-menu';
}

export function parseBase64ImageDataUrl(dataUrl) {
  if (!dataUrl || typeof dataUrl !== 'string') {
    const err = new Error('Arquivo de imagem inválido.');
    err.status = 400;
    err.code = 'VALIDATION_ERROR';
    throw err;
  }

  const match = dataUrl.match(/^data:(image\/(?:jpeg|jpg|png|webp|gif));base64,([A-Za-z0-9+/=]+)$/);
  if (!match) {
    const err = new Error('Formato não suportado. Use JPG, PNG, WebP ou GIF.');
    err.status = 400;
    err.code = 'VALIDATION_ERROR';
    throw err;
  }

  const mime = match[1];
  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length > 5 * 1024 * 1024) {
    const err = new Error('A imagem excede o limite de 5 MB.');
    err.status = 413;
    err.code = 'PAYLOAD_TOO_LARGE';
    throw err;
  }
  if (!hasValidImageMagicBytes(mime, buffer)) {
    const err = new Error('Conteúdo binário da imagem inválido ou corrompido.');
    err.status = 400;
    err.code = 'VALIDATION_ERROR';
    throw err;
  }

  const ext = EXT_BY_MIME[mime] || 'jpg';
  return { mime, ext, buffer };
}

export function computeCloudinarySignature(params = {}, apiSecret = '') {
  const cleanPairs = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`);
  const toSign = `${cleanPairs.join('&')}${apiSecret}`;
  return crypto.createHash('sha1').update(toSign, 'utf8').digest('hex');
}

async function storeImageLocallyAndPg(
  db,
  { mime, ext, buffer, tenantId = 1, uploadsDir, disableLocalUploads = false }
) {
  const filename = `menu-${crypto.randomBytes(8).toString('hex')}.${ext}`;

  if (!disableLocalUploads && uploadsDir) {
    try {
      await fs.mkdir(uploadsDir, { recursive: true });
      await fs.writeFile(path.join(uploadsDir, filename), buffer);
    } catch {
      // Ignore read-only/ephemeral disk errors; image is persisted in PostgreSQL below
    }
  }

  await db.query(
    `INSERT INTO uploaded_images (filename, mime_type, data, tenant_id)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (filename) DO UPDATE SET mime_type = EXCLUDED.mime_type, data = EXCLUDED.data
     WHERE uploaded_images.tenant_id = EXCLUDED.tenant_id`,
    [filename, mime, buffer, tenantId]
  );

  return `/api/uploads/${filename}`;
}

export async function uploadImageWithAdapter(
  db,
  {
    dataUrl,
    tenantId = 1,
    uploadsDir,
    disableLocalUploads = false,
    config = {},
    fetcher = globalThis.fetch,
  } = {}
) {
  const { mime, ext, buffer } = parseBase64ImageDataUrl(dataUrl);
  const requestedProvider = String(config.imageStorageProvider || 'LOCAL_PG')
    .trim()
    .toUpperCase();
  const hasCloudinaryCreds = Boolean(
    config.cloudinaryCloudName && config.cloudinaryApiKey && config.cloudinaryApiSecret
  );

  let fallbackUsed = false;

  if (requestedProvider === 'CLOUDINARY' && hasCloudinaryCreds) {
    const timestamp = Math.floor(Date.now() / 1000);
    const folder = sanitizeCloudinaryFolder(config.cloudinaryFolder);
    const publicId = `tenant-${tenantId}-${crypto.randomBytes(8).toString('hex')}`;
    const signature = computeCloudinarySignature(
      { folder, public_id: publicId, timestamp },
      config.cloudinaryApiSecret
    );

    const endpoint = `https://api.cloudinary.com/v1_1/${encodeURIComponent(
      config.cloudinaryCloudName
    )}/image/upload`;

    try {
      const res = await fetchWithPolicy(
        endpoint,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            file: dataUrl,
            api_key: config.cloudinaryApiKey,
            timestamp,
            folder,
            public_id: publicId,
            signature,
          }),
        },
        {
          provider: 'CLOUDINARY',
          timeoutMs: Math.max(8000, config.externalHttpTimeoutMs || 10000),
          maxRetries: config.externalHttpMaxRetries ?? 1,
          fetcher,
        }
      );

      if (res.ok && res.json?.secure_url) {
        await recordExternalIntegrationLog(db, {
          tenantId,
          provider: 'CLOUDINARY',
          operation: 'UPLOAD_IMAGE',
          status: 'SUCCESS',
          httpStatus: res.status,
          durationMs: res.durationMs,
          meta: { bytes: buffer.length, format: res.json.format || ext },
        });
        return {
          url: String(res.json.secure_url),
          provider: 'CLOUDINARY',
          fallbackUsed: false,
        };
      }

      throw Object.assign(new Error(`Upload Cloudinary recusado (HTTP ${res.status}).`), {
        code: `CLOUDINARY_HTTP_${res.status}`,
        httpStatus: res.status,
        durationMs: res.durationMs,
      });
    } catch (err) {
      if (config.imageStorageFallbackLocal === false) {
        await recordExternalIntegrationLog(db, {
          tenantId,
          provider: 'CLOUDINARY',
          operation: 'UPLOAD_IMAGE',
          status: err.code === 'CIRCUIT_OPEN' ? 'CIRCUIT_OPEN' : 'FAILED',
          httpStatus: err.httpStatus || 502,
          durationMs: err.durationMs || 0,
          errorCode: err.code || 'CLOUDINARY_UPLOAD_FAILED',
          meta: { bytes: buffer.length },
        });
        const outErr = new Error('Falha no serviço externo de imagens. Tente novamente.');
        outErr.status = 502;
        outErr.code = 'IMAGE_UPLOAD_FAILED';
        throw outErr;
      }

      fallbackUsed = true;
      await recordExternalIntegrationLog(db, {
        tenantId,
        provider: 'CLOUDINARY',
        operation: 'UPLOAD_IMAGE',
        status: 'FALLBACK',
        httpStatus: err.httpStatus || 502,
        durationMs: err.durationMs || 0,
        errorCode: err.code || 'CLOUDINARY_FALLBACK_LOCAL',
        meta: { bytes: buffer.length },
      });
    }
  }

  const startNs = process.hrtime.bigint();
  const localUrl = await storeImageLocallyAndPg(db, {
    mime,
    ext,
    buffer,
    tenantId,
    uploadsDir,
    disableLocalUploads,
  });
  const durationMs = Math.round(Number(process.hrtime.bigint() - startNs) / 1e6);

  await recordExternalIntegrationLog(db, {
    tenantId,
    provider: 'LOCAL_PG',
    operation: 'UPLOAD_IMAGE',
    status: fallbackUsed ? 'FALLBACK' : 'SUCCESS',
    httpStatus: 201,
    durationMs,
    meta: { bytes: buffer.length, ext },
  });

  return {
    url: localUrl,
    provider: 'LOCAL_PG',
    fallbackUsed,
  };
}
