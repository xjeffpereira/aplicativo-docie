import { createMercadoPagoProvider } from './mercadoPagoProvider.js';

export const PAYMENT_PROVIDERS = Object.freeze(['MERCADO_PAGO']);

export const GATEWAY_PAYMENT_STATUSES = Object.freeze([
  'AGUARDANDO_PAGAMENTO',
  'APROVADO',
  'RECUSADO',
  'EXPIRADO',
  'ESTORNADO_PARCIAL',
  'ESTORNADO',
  'CANCELADO',
]);

export const PAYMENT_STATUS_TRANSITIONS = Object.freeze({
  AGUARDANDO_PAGAMENTO: Object.freeze([
    'AGUARDANDO_PAGAMENTO',
    'APROVADO',
    'RECUSADO',
    'EXPIRADO',
    'CANCELADO',
  ]),
  RECUSADO: Object.freeze(['RECUSADO', 'APROVADO', 'EXPIRADO', 'CANCELADO']),
  EXPIRADO: Object.freeze(['EXPIRADO']),
  CANCELADO: Object.freeze(['CANCELADO']),
  APROVADO: Object.freeze(['APROVADO', 'ESTORNADO_PARCIAL', 'ESTORNADO']),
  ESTORNADO_PARCIAL: Object.freeze(['ESTORNADO_PARCIAL', 'ESTORNADO']),
  ESTORNADO: Object.freeze(['ESTORNADO']),
});

const SENSITIVE_KEYS = new Set([
  'token',
  'access_token',
  'refresh_token',
  'webhook_secret',
  'secret',
  'authorization',
  'card',
  'card_number',
  'pan',
  'cvv',
  'security_code',
  'email',
  'phone',
  'identification',
  'payer',
  'first_name',
  'last_name',
  'street_name',
  'zip_code',
  'address',
]);

export function normalizePaymentProvider(raw = 'MERCADO_PAGO') {
  const normalized = String(raw || 'MERCADO_PAGO')
    .trim()
    .toUpperCase()
    .replace(/-/g, '_');
  if (!PAYMENT_PROVIDERS.includes(normalized)) {
    const err = new Error(
      `Provedor de pagamento não suportado: "${raw}". Use: ${PAYMENT_PROVIDERS.join(', ')}.`
    );
    err.status = 400;
    err.code = 'VALIDATION_ERROR';
    throw err;
  }
  return normalized;
}

export function canAdvancePaymentStatus(currentStatus, nextStatus) {
  const current = String(currentStatus || 'AGUARDANDO_PAGAMENTO').trim().toUpperCase();
  const next = String(nextStatus || '').trim().toUpperCase();
  const allowed = PAYMENT_STATUS_TRANSITIONS[current] || [];
  return allowed.includes(next);
}

/**
 * Remove sensitive credentials, card data, and personal PII before storing gateway snapshots.
 */
export function sanitizeGatewayObject(value, depth = 0) {
  if (depth > 4) return '[TRUNCATED]';
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => sanitizeGatewayObject(item, depth + 1));
  }
  if (typeof value !== 'object') {
    return value;
  }

  const out = {};
  for (const [key, val] of Object.entries(value)) {
    const lower = key.toLowerCase();
    if (
      SENSITIVE_KEYS.has(lower) ||
      lower.includes('token') ||
      lower.includes('secret') ||
      lower.includes('password') ||
      lower.includes('card')
    ) {
      out[key] = '[REDACTED]';
    } else {
      out[key] = sanitizeGatewayObject(val, depth + 1);
    }
  }
  return out;
}

/**
 * Redact tokens, emails, CPFs, and oversized strings from provider error messages before logging/persisting.
 */
export function sanitizeErrorMessage(message, fallback = 'Erro na operação de pagamento.') {
  const raw = String(message || '').trim();
  if (!raw) return fallback;
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/\b(?:APP_USR|TEST)-[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[REDACTED_EMAIL]')
    .replace(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, '[REDACTED_DOC]')
    .replace(/\b[A-Za-z0-9_-]{36,}\b/g, '[REDACTED_TOKEN]')
    .slice(0, 300);
}

export function getPaymentProviderAdapter(providerName = 'MERCADO_PAGO', config = {}) {
  const normalized = normalizePaymentProvider(providerName);
  if (normalized === 'MERCADO_PAGO') {
    return createMercadoPagoProvider(config);
  }
  const err = new Error(`Provedor de pagamento indisponível: ${normalized}`);
  err.status = 400;
  err.code = 'PAYMENT_PROVIDER_UNSUPPORTED';
  throw err;
}
