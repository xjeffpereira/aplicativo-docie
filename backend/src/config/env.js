import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function safeRootDir() {
  try {
    const filename = fileURLToPath(import.meta.url);
    return path.resolve(path.dirname(filename), '..', '..', '..');
  } catch {
    return '';
  }
}

const rootDir = safeRootDir();

function loadEnvFile(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return;
    const content = fs.readFileSync(filePath, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eqIndex = line.indexOf('=');
      if (eqIndex === -1) continue;
      const key = line.slice(0, eqIndex).trim();
      let value = line.slice(eqIndex + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      if (process.env[key] === undefined) {
        process.env[key] = value;
      }
    }
  } catch {
    // Ignore filesystem errors in serverless/Worker runtimes without local .env files
  }
}

if (rootDir) {
  loadEnvFile(path.join(rootDir, '.env'));
  loadEnvFile(path.join(rootDir, 'backend', '.env'));
}

export const INSECURE_SECRETS = new Set([
  'docie-dev-secret-change-me',
  'troque-esta-chave-secreta-em-producao',
  'changeme',
  'secret',
]);

function parsePositiveInt(value, fallback) {
  const num = Number(value);
  return Number.isInteger(num) && num > 0 ? num : fallback;
}

function parseNonNegativeNumber(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? num : fallback;
}

function required(name, devDefault, runtimeEnv = process.env) {
  const value = runtimeEnv[name];
  if (value) return value;
  if (runtimeEnv.NODE_ENV === 'production') {
    throw new Error(`Variável de ambiente ${name} é obrigatória em produção.`);
  }
  return devDefault;
}

function validateProductionJwtSecret(secret) {
  if (!secret || typeof secret !== 'string') {
    throw new Error('Variável de ambiente JWT_SECRET é obrigatória em produção.');
  }
  const trimmed = secret.trim();
  if (INSECURE_SECRETS.has(trimmed) || trimmed.length < 32) {
    throw new Error('Variável de ambiente JWT_SECRET é insegura ou curta demais (mínimo 32 caracteres) em produção.');
  }
  return trimmed;
}

function validateCorsOrigin(corsOrigin, isProduction) {
  const raw = String(corsOrigin || '').trim();
  if (!raw) {
    if (isProduction) {
      throw new Error('Variável de ambiente CORS_ORIGIN é obrigatória em produção.');
    }
    return 'http://localhost:5173';
  }
  if (isProduction) {
    const origins = raw.split(',').map((o) => o.trim()).filter(Boolean);
    if (origins.length === 0 || origins.includes('*')) {
      throw new Error('Variável de ambiente CORS_ORIGIN não pode conter "*" em produção.');
    }
  }
  return raw;
}

export function validateEnv(runtimeEnv = process.env) {
  const nodeEnv = runtimeEnv.NODE_ENV || 'development';
  const isProduction = nodeEnv === 'production';
  const seedOnStartup = String(runtimeEnv.SEED_ON_STARTUP || '').toLowerCase() === 'true';

  if (
    !isProduction &&
    runtimeEnv.MP_SANDBOX_MODE !== undefined &&
    String(runtimeEnv.MP_SANDBOX_MODE).trim().toLowerCase() === 'false'
  ) {
    throw new Error(
      'MP_SANDBOX_MODE=false (credenciais de produção do gateway) não é permitido fora de NODE_ENV=production.'
    );
  }

  const mpSandboxMode =
    runtimeEnv.MP_SANDBOX_MODE !== undefined
      ? String(runtimeEnv.MP_SANDBOX_MODE).trim().toLowerCase() !== 'false'
      : !isProduction;

  const databaseUrl = required(
    'DATABASE_URL',
    'postgresql://docie:docie123@localhost:5432/docie_db',
    runtimeEnv
  );

  const jwtSecret = isProduction
    ? validateProductionJwtSecret(runtimeEnv.JWT_SECRET)
    : runtimeEnv.JWT_SECRET || 'docie-dev-secret-change-me';

  const corsOrigin = validateCorsOrigin(runtimeEnv.CORS_ORIGIN, isProduction);

  let adminPassword = runtimeEnv.ADMIN_PASSWORD || '';
  if (isProduction) {
    if (seedOnStartup && (!adminPassword || adminPassword === 'admin123' || String(adminPassword).length < 10)) {
      throw new Error(
        'Variável de ambiente ADMIN_PASSWORD é obrigatória e deve ter ao menos 10 caracteres (diferente do padrão) quando SEED_ON_STARTUP=true em produção.'
      );
    }
  } else if (!adminPassword) {
    adminPassword = 'admin123';
  }

  const mpAccessToken = String(runtimeEnv.MP_ACCESS_TOKEN || '').trim();
  const mpWebhookSecret = String(runtimeEnv.MP_WEBHOOK_SECRET || '').trim();
  const mpNotificationUrl = String(runtimeEnv.MP_NOTIFICATION_URL || '').trim();
  const appPublicUrl =
    String(runtimeEnv.APP_PUBLIC_URL || 'http://localhost:5173').trim().replace(/\/+$/, '') ||
    'http://localhost:5173';

  if (isProduction && !mpSandboxMode && mpAccessToken) {
    if (mpWebhookSecret.length < 16) {
      throw new Error(
        'Variável de ambiente MP_WEBHOOK_SECRET (mínimo 16 caracteres) é obrigatória quando MP_ACCESS_TOKEN está ativo em produção.'
      );
    }
    if (!/^https:\/\//i.test(appPublicUrl)) {
      throw new Error(
        'Variável de ambiente APP_PUBLIC_URL deve usar HTTPS quando o gateway está ativo em produção.'
      );
    }
    if (mpNotificationUrl && !/^https:\/\//i.test(mpNotificationUrl)) {
      throw new Error('Variável de ambiente MP_NOTIFICATION_URL deve usar HTTPS em produção.');
    }
  }

  const postalCodeProvider =
    String(runtimeEnv.POSTAL_CODE_PROVIDER || 'VIACEP').trim().toUpperCase() || 'VIACEP';
  const locationProvider =
    String(runtimeEnv.LOCATION_PROVIDER || 'IBGE').trim().toUpperCase() || 'IBGE';
  const emailProvider =
    String(runtimeEnv.EMAIL_PROVIDER || 'RESEND').trim().toUpperCase() || 'RESEND';
  const resendApiKey = String(runtimeEnv.RESEND_API_KEY || '').trim();
  const emailFrom = String(runtimeEnv.EMAIL_FROM || '').trim();
  const emailReplyTo = String(runtimeEnv.EMAIL_REPLY_TO || '').trim();
  const resendDailyQuotaLimit = parsePositiveInt(runtimeEnv.RESEND_DAILY_QUOTA_LIMIT, 100);
  const resendMonthlyQuotaLimit = parsePositiveInt(runtimeEnv.RESEND_MONTHLY_QUOTA_LIMIT, 3000);
  const imageStorageProvider =
    String(runtimeEnv.IMAGE_STORAGE_PROVIDER || 'LOCAL_PG').trim().toUpperCase() || 'LOCAL_PG';
  const cloudinaryCloudName = String(runtimeEnv.CLOUDINARY_CLOUD_NAME || '').trim();
  const cloudinaryApiKey = String(runtimeEnv.CLOUDINARY_API_KEY || '').trim();
  const cloudinaryApiSecret = String(runtimeEnv.CLOUDINARY_API_SECRET || '').trim();
  const cloudinaryFolder = String(runtimeEnv.CLOUDINARY_FOLDER || 'docie-menu').trim() || 'docie-menu';
  const imageStorageFallbackLocal =
    runtimeEnv.IMAGE_STORAGE_FALLBACK_LOCAL !== undefined
      ? String(runtimeEnv.IMAGE_STORAGE_FALLBACK_LOCAL).trim().toLowerCase() !== 'false'
      : true;

  if (!['LOCAL_PG', 'CLOUDINARY'].includes(imageStorageProvider)) {
    throw new Error('Variável IMAGE_STORAGE_PROVIDER inválida. Use LOCAL_PG ou CLOUDINARY.');
  }
  if (
    isProduction &&
    imageStorageProvider === 'CLOUDINARY' &&
    (!cloudinaryCloudName || !cloudinaryApiKey || !cloudinaryApiSecret)
  ) {
    throw new Error(
      'Credenciais CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY e CLOUDINARY_API_SECRET são obrigatórias quando IMAGE_STORAGE_PROVIDER=CLOUDINARY em produção.'
    );
  }
  if (isProduction && resendApiKey && !emailFrom) {
    throw new Error(
      'Variável EMAIL_FROM é obrigatória quando RESEND_API_KEY está configurada em produção.'
    );
  }

  return Object.freeze({
    nodeEnv,
    isProduction,
    port: parsePositiveInt(runtimeEnv.PORT, 3001),
    databaseUrl,
    jwtSecret,
    jwtTtlSeconds: parsePositiveInt(runtimeEnv.JWT_TTL_SECONDS, 60 * 60 * 12),
    corsOrigin,
    adminEmail: runtimeEnv.ADMIN_EMAIL || 'admin@docie.com.br',
    adminPassword,
    autoPriceCheckMinutes: parseNonNegativeNumber(runtimeEnv.AUTO_PRICE_CHECK_MINUTES, 0),
    seedOnStartup,
    defaultTenantId: parsePositiveInt(runtimeEnv.DEFAULT_TENANT_ID, 1),
    defaultTenantSlug: String(runtimeEnv.DEFAULT_TENANT_SLUG || 'docie-principal').trim() || 'docie-principal',
    channelSyncSecret: runtimeEnv.CHANNEL_SYNC_SECRET || '',
    paymentProvider: String(runtimeEnv.PAYMENT_PROVIDER || 'MERCADO_PAGO').trim().toUpperCase() || 'MERCADO_PAGO',
    mpSandboxMode,
    mpAccessToken,
    mpWebhookSecret,
    mpNotificationUrl,
    appPublicUrl,
    paymentWebhookToleranceSeconds: parseNonNegativeNumber(
      runtimeEnv.PAYMENT_WEBHOOK_TOLERANCE_SECONDS,
      300
    ),
    rateLimitLoginMax: parsePositiveInt(runtimeEnv.RATE_LIMIT_LOGIN_MAX, 10),
    rateLimitOrdersMax: parsePositiveInt(runtimeEnv.RATE_LIMIT_ORDERS_MAX, 20),
    rateLimitTrackMax: parsePositiveInt(runtimeEnv.RATE_LIMIT_TRACK_MAX, 30),
    rateLimitCepMax: parsePositiveInt(runtimeEnv.RATE_LIMIT_CEP_MAX, 30),
    postalCodeProvider,
    locationProvider,
    emailProvider,
    resendApiKey,
    emailFrom,
    emailReplyTo,
    resendDailyQuotaLimit,
    resendMonthlyQuotaLimit,
    imageStorageProvider,
    cloudinaryCloudName,
    cloudinaryApiKey,
    cloudinaryApiSecret,
    cloudinaryFolder,
    imageStorageFallbackLocal,
    externalHttpTimeoutMs: parsePositiveInt(runtimeEnv.EXTERNAL_HTTP_TIMEOUT_MS, 4500),
    externalHttpMaxRetries: Math.min(
      3,
      Math.max(0, Math.round(parseNonNegativeNumber(runtimeEnv.EXTERNAL_HTTP_MAX_RETRIES, 1)))
    ),
  });
}

export const env = {
  get nodeEnv() {
    return process.env.NODE_ENV || 'development';
  },
  get isProduction() {
    return process.env.NODE_ENV === 'production';
  },
  get port() {
    return parsePositiveInt(process.env.PORT, 3001);
  },
  get databaseUrl() {
    return required('DATABASE_URL', 'postgresql://docie:docie123@localhost:5432/docie_db');
  },
  get jwtSecret() {
    if (process.env.NODE_ENV === 'production') {
      return validateProductionJwtSecret(process.env.JWT_SECRET);
    }
    return process.env.JWT_SECRET || 'docie-dev-secret-change-me';
  },
  get jwtTtlSeconds() {
    return parsePositiveInt(process.env.JWT_TTL_SECONDS, 60 * 60 * 12);
  },
  get corsOrigin() {
    return validateCorsOrigin(process.env.CORS_ORIGIN, process.env.NODE_ENV === 'production');
  },
  get adminEmail() {
    return process.env.ADMIN_EMAIL || 'admin@docie.com.br';
  },
  get adminPassword() {
    return required('ADMIN_PASSWORD', 'admin123');
  },
  get autoPriceCheckMinutes() {
    return parseNonNegativeNumber(process.env.AUTO_PRICE_CHECK_MINUTES, 0);
  },
  get seedOnStartup() {
    return String(process.env.SEED_ON_STARTUP || '').toLowerCase() === 'true';
  },
  get channelSyncSecret() {
    return process.env.CHANNEL_SYNC_SECRET || '';
  },
  get defaultTenantId() {
    return parsePositiveInt(process.env.DEFAULT_TENANT_ID, 1);
  },
  get defaultTenantSlug() {
    return String(process.env.DEFAULT_TENANT_SLUG || 'docie-principal').trim() || 'docie-principal';
  },
};
