import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';

import { validateEnv } from '../src/config/env.js';
import {
  createMercadoPagoProvider,
  mapMercadoPagoStatus,
  verifyMercadoPagoSignature,
} from '../src/services/payments/mercadoPagoProvider.js';
import {
  canAdvancePaymentStatus,
  normalizePaymentProvider,
  sanitizeErrorMessage,
  sanitizeGatewayObject,
} from '../src/services/payments/paymentProvider.js';

function signMpManifest({ dataId, xRequestId, ts, secret }) {
  const parts = [];
  if (dataId) parts.push(`id:${String(dataId).toLowerCase()}`);
  if (xRequestId) parts.push(`request-id:${xRequestId}`);
  parts.push(`ts:${ts}`);
  const manifest = `${parts.join(';')};`;
  const v1 = crypto.createHmac('sha256', secret).update(manifest).digest('hex');
  return `ts=${ts},v1=${v1}`;
}

test('PaymentProvider verifies Mercado Pago x-signature HMAC-SHA256 safely', () => {
  const secret = 'mp-webhook-test-secret-0123456789';
  const nowSec = 1730000000;
  const xRequestId = 'req-uuid-123';
  const dataId = '99887766';
  const validHeader = signMpManifest({ dataId, xRequestId, ts: nowSec, secret });

  assert.deepEqual(
    verifyMercadoPagoSignature({
      xSignature: validHeader,
      xRequestId,
      dataId,
      webhookSecret: secret,
      toleranceSeconds: 300,
      nowSeconds: nowSec + 10,
    }),
    { valid: true, reason: null, ts: String(nowSec) }
  );

  // Tampered hash fails
  const badHash = verifyMercadoPagoSignature({
    xSignature: `ts=${nowSec},v1=${'0'.repeat(64)}`,
    xRequestId,
    dataId,
    webhookSecret: secret,
    toleranceSeconds: 300,
    nowSeconds: nowSec,
  });
  assert.equal(badHash.valid, false);
  assert.equal(badHash.reason, 'signature_mismatch');

  // Expired timestamp fails
  const expired = verifyMercadoPagoSignature({
    xSignature: validHeader,
    xRequestId,
    dataId,
    webhookSecret: secret,
    toleranceSeconds: 300,
    nowSeconds: nowSec + 301,
  });
  assert.equal(expired.valid, false);
  assert.equal(expired.reason, 'expired_timestamp');

  // Missing webhook secret fails closed
  const noSecret = verifyMercadoPagoSignature({
    xSignature: validHeader,
    xRequestId,
    dataId,
    webhookSecret: '',
    nowSeconds: nowSec,
  });
  assert.equal(noSecret.valid, false);

  // Missing dataId or xRequestId fails closed by default
  const noDataId = verifyMercadoPagoSignature({
    xSignature: signMpManifest({ dataId: '', xRequestId, ts: nowSec, secret }),
    xRequestId,
    dataId: '',
    webhookSecret: secret,
    nowSeconds: nowSec,
  });
  assert.deepEqual(noDataId, { valid: false, reason: 'missing_data_id' });

  const noReqId = verifyMercadoPagoSignature({
    xSignature: signMpManifest({ dataId, xRequestId: '', ts: nowSec, secret }),
    xRequestId: '',
    dataId,
    webhookSecret: secret,
    nowSeconds: nowSec,
  });
  assert.deepEqual(noReqId, { valid: false, reason: 'missing_request_id' });
});

test('PaymentProvider enforces sandbox in non-production, maps MP statuses, builds exact preference payloads, and protects state transitions', () => {
  // Cannot force production gateway mode outside NODE_ENV=production
  assert.throws(
    () =>
      validateEnv({
        NODE_ENV: 'development',
        MP_SANDBOX_MODE: 'false',
      }),
    /MP_SANDBOX_MODE=false/
  );

  // Production gateway with active token requires strong webhook secret and HTTPS URLs
  const prodBaseEnv = {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://user:pass@db.example.com/docie?sslmode=require',
    JWT_SECRET: 'super-secure-jwt-secret-with-32-plus-chars',
    CORS_ORIGIN: 'https://docie.web.app',
    MP_SANDBOX_MODE: 'false',
    MP_ACCESS_TOKEN: 'APP_USR-1234567890-token',
    MP_WEBHOOK_SECRET: 'short',
    APP_PUBLIC_URL: 'https://docie.web.app',
  };
  assert.throws(() => validateEnv(prodBaseEnv), /MP_WEBHOOK_SECRET/);
  assert.throws(
    () =>
      validateEnv({
        ...prodBaseEnv,
        MP_WEBHOOK_SECRET: 'prod-webhook-secret-16plus',
        APP_PUBLIC_URL: 'http://docie.web.app',
      }),
    /APP_PUBLIC_URL.*HTTPS/
  );
  assert.throws(
    () =>
      validateEnv({
        ...prodBaseEnv,
        MP_WEBHOOK_SECRET: 'prod-webhook-secret-16plus',
        APP_PUBLIC_URL: 'https://docie.web.app',
        MP_NOTIFICATION_URL: 'http://api.docie.com/webhooks/payments/MERCADO_PAGO',
      }),
    /MP_NOTIFICATION_URL.*HTTPS/
  );
  const validProd = validateEnv({
    ...prodBaseEnv,
    MP_WEBHOOK_SECRET: 'prod-webhook-secret-16plus',
    APP_PUBLIC_URL: 'https://docie.web.app',
    MP_NOTIFICATION_URL: 'https://api.docie.com/api/v1/webhooks/payments/MERCADO_PAGO',
  });
  assert.equal(validProd.mpSandboxMode, false);

  const devProvider = createMercadoPagoProvider({
    isProduction: false,
    mpSandboxMode: true,
    mpAccessToken: 'TEST-123456',
    appPublicUrl: 'https://docie.web.app',
    mpNotificationUrl: 'https://api.docie.com/api/v1/webhooks/payments/MERCADO_PAGO',
  });

  assert.throws(
    () => devProvider.assertSandboxAllowed(false),
    (err) => err.status === 400 && err.code === 'GATEWAY_PROD_FORBIDDEN_IN_DEV'
  );

  const { payload } = devProvider.buildPreferencePayload({
    order: {
      order_code: 'DOC-A1B2C3D4',
      tenant_id: 1,
      fulfillment_type: 'DELIVERY',
      neighborhood_snapshot: 'Centro',
      subtotal: 100,
      delivery_fee: 10,
      discount_amount: 15,
      total: 95,
    },
    items: [
      {
        menu_item_id: 5,
        item_name_snapshot: 'Bolo de Brigadeiro',
        quantity: 1,
        unit_price_snapshot: 100,
        line_total: 100,
      },
    ],
    internalReference: 'payref_abc123',
    pixEnabled: true,
    cardEnabled: false,
    expirationMinutes: 25,
    now: new Date('2026-12-17T10:00:00.000Z'),
  });

  // Coupon discount consolidates total so MP charges exact 95.00 BRL
  assert.equal(payload.external_reference, 'payref_abc123');
  assert.equal(payload.items.length, 1);
  assert.equal(payload.items[0].unit_price, 95);
  assert.equal(payload.auto_return, 'approved');
  assert.match(payload.back_urls.success, /#\/track\?order=DOC-A1B2C3D4&checkout_return=success$/);
  assert.equal(
    payload.payment_methods.excluded_payment_types.some((t) => t.id === 'credit_card'),
    true
  );
  assert.equal(
    payload.payment_methods.excluded_payment_types.some((t) => t.id === 'bank_transfer'),
    false
  );

  // Status mapping
  assert.equal(mapMercadoPagoStatus('approved', 'accredited', 100, 0), 'APROVADO');
  assert.equal(mapMercadoPagoStatus('pending', 'pending_waiting_transfer', 100, 0), 'AGUARDANDO_PAGAMENTO');
  assert.equal(mapMercadoPagoStatus('rejected', 'cc_rejected_insufficient_amount', 100, 0), 'RECUSADO');
  assert.equal(mapMercadoPagoStatus('cancelled', 'expired', 100, 0), 'EXPIRADO');
  assert.equal(mapMercadoPagoStatus('cancelled', 'by_collector', 100, 0), 'CANCELADO');
  assert.equal(mapMercadoPagoStatus('refunded', '', 100, 40), 'ESTORNADO_PARCIAL');
  assert.equal(mapMercadoPagoStatus('refunded', '', 100, 100), 'ESTORNADO');

  // Monotonic state machine
  assert.equal(canAdvancePaymentStatus('APROVADO', 'AGUARDANDO_PAGAMENTO'), false);
  assert.equal(canAdvancePaymentStatus('APROVADO', 'RECUSADO'), false);
  assert.equal(canAdvancePaymentStatus('APROVADO', 'ESTORNADO_PARCIAL'), true);
  assert.equal(canAdvancePaymentStatus('ESTORNADO', 'APROVADO'), false);
  assert.equal(canAdvancePaymentStatus('AGUARDANDO_PAGAMENTO', 'EXPIRADO'), true);

  assert.equal(normalizePaymentProvider('mercado-pago'), 'MERCADO_PAGO');
  assert.throws(() => normalizePaymentProvider('pagseguro'), (err) => err.status === 400);

  // Sanitizer strips credentials, card data, and personal PII
  const clean = sanitizeGatewayObject({
    id: '123',
    access_token: 'SECRET-TOKEN',
    card: { last_four_digits: '4242', security_code: '999' },
    payer: { email: 'cliente@teste.com', identification: { number: '12345678900' } },
    nested: { pan: '4111111111111111', safe: 'ok' },
  });
  assert.equal(clean.access_token, '[REDACTED]');
  assert.equal(clean.card, '[REDACTED]');
  assert.equal(clean.payer, '[REDACTED]');
  assert.equal(clean.nested.pan, '[REDACTED]');
  assert.equal(clean.nested.safe, 'ok');

  // Error sanitizer redacts bearer tokens, gateway keys, emails, and CPFs
  const sanitizedErr = sanitizeErrorMessage(
    'Bearer abcdef12345 APP_USR-1234567890 TEST-9876543210 user@example.com 123.456.789-00'
  );
  assert.equal(sanitizedErr.includes('abcdef12345'), false);
  assert.equal(sanitizedErr.includes('APP_USR-1234567890'), false);
  assert.equal(sanitizedErr.includes('TEST-9876543210'), false);
  assert.equal(sanitizedErr.includes('user@example.com'), false);
  assert.equal(sanitizedErr.includes('123.456.789-00'), false);
});
