import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import test from 'node:test';

import { createApp } from '../src/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { createPool } from '../src/db/pool.js';
import { hashPassword, signToken } from '../src/services/authService.js';

const RAW_PG_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || '';
function isLocalPgUrl(url) {
  try {
    const host = new URL(url).hostname;
    return ['localhost', '127.0.0.1', '::1', 'postgres'].includes(host);
  } catch {
    return false;
  }
}
const PG_URL =
  process.env.TEST_DATABASE_URL || (isLocalPgUrl(RAW_PG_URL) ? RAW_PG_URL : '');

const TEST_SECRET = 'pg-payments-lifecycle-secret-32-plus-chars!';
const FAKE_MP_TOKEN = 'TEST-SECRET-ACCESS-TOKEN-DO-NOT-LOG';
const FAKE_WEBHOOK_SECRET = 'mp-test-webhook-secret-do-not-log';

function buildSignedHeaders({ dataId, requestId, ts = Math.floor(Date.now() / 1000), secret = FAKE_WEBHOOK_SECRET }) {
  const manifest = `id:${String(dataId).toLowerCase()};request-id:${requestId};ts:${ts};`;
  const v1 = crypto.createHmac('sha256', secret).update(manifest).digest('hex');
  return {
    'Content-Type': 'application/json',
    'x-request-id': requestId,
    'x-signature': `ts=${ts},v1=${v1}`,
  };
}

test('PostgreSQL integration: Checkout Pro payment sessions, signed webhooks, out-of-order, expiration, cancel & refunds', {
  skip: !PG_URL ? 'TEST_DATABASE_URL (ou DATABASE_URL local) não definido.' : false,
}, async (t) => {
  const pool = createPool(PG_URL);
  const { rows: tblCheck } = await pool.query(
    `SELECT to_regclass('public.external_integration_logs') AS tbl`
  );
  if (!tblCheck[0]?.tbl) {
    await runMigrations(pool);
  }

  const uniqueSuffix = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
  let tenantAId = null;
  let tenantBId = null;
  let userAdminA = null;
  let userOpA = null;
  let userAdminB = null;

  // Dynamic sandbox mock for Mercado Pago HTTP API
  const mpMockState = {
    prefCounter: 5000,
    createPrefCalls: 0,
    prefDelayMs: 0,
    failNextPrefCount: 0,
    paymentsById: new Map(),
    cancelCalls: [],
    refundCalls: [],
    refundDelayMs: 0,
    refundCounter: 800,
  };

  const mockFetcher = async (url, init = {}) => {
    const method = String(init.method || 'GET').toUpperCase();
    const parsedUrl = new URL(url);
    const body = init.body ? JSON.parse(init.body) : {};

    if (parsedUrl.hostname === 'api.mercadopago.com' && parsedUrl.pathname === '/checkout/preferences' && method === 'POST') {
      if (mpMockState.prefDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, mpMockState.prefDelayMs));
      }
      if (mpMockState.failNextPrefCount > 0) {
        mpMockState.failNextPrefCount -= 1;
        return {
          ok: false,
          status: 502,
          async text() {
            return JSON.stringify({ message: 'Transient upstream timeout TEST-SHOULD-REDACT' });
          },
        };
      }
      mpMockState.createPrefCalls += 1;
      const prefId = `pref_sb_${++mpMockState.prefCounter}_${uniqueSuffix}`;
      return {
        ok: true,
        status: 201,
        async text() {
          return JSON.stringify({
            id: prefId,
            init_point: `https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=${prefId}`,
            sandbox_init_point: `https://sandbox.mercadopago.com.br/checkout/v1/redirect?pref_id=${prefId}`,
            external_reference: body.external_reference,
          });
        },
      };
    }

    const payMatch = parsedUrl.pathname.match(/^\/v1\/payments\/([^/]+)$/);
    if (parsedUrl.hostname === 'api.mercadopago.com' && payMatch) {
      const mpPayId = decodeURIComponent(payMatch[1]);
      if (method === 'GET') {
        const record = mpMockState.paymentsById.get(mpPayId);
        if (!record) {
          return { ok: false, status: 404, async text() { return JSON.stringify({ message: 'Payment not found' }); } };
        }
        return {
          ok: true,
          status: 200,
          async text() {
            return JSON.stringify(record);
          },
        };
      }
      if (method === 'PUT') {
        mpMockState.cancelCalls.push({ mpPayId, body });
        const existing = mpMockState.paymentsById.get(mpPayId) || { id: mpPayId };
        const updated = { ...existing, status: body.status || 'cancelled', status_detail: 'by_collector' };
        mpMockState.paymentsById.set(mpPayId, updated);
        return {
          ok: true,
          status: 200,
          async text() {
            return JSON.stringify(updated);
          },
        };
      }
    }

    const refundMatch = parsedUrl.pathname.match(/^\/v1\/payments\/([^/]+)\/refunds$/);
    if (parsedUrl.hostname === 'api.mercadopago.com' && refundMatch && method === 'POST') {
      if (mpMockState.refundDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, mpMockState.refundDelayMs));
      }
      const mpPayId = decodeURIComponent(refundMatch[1]);
      mpMockState.refundCalls.push({ mpPayId, body, idem: init.headers?.['X-Idempotency-Key'] });
      const refId = ++mpMockState.refundCounter;
      return {
        ok: true,
        status: 201,
        async text() {
          return JSON.stringify({
            id: refId,
            payment_id: mpPayId,
            amount: body.amount,
            status: 'approved',
            refund_mode: 'standard',
          });
        },
      };
    }

    throw new Error(`Unexpected fetch in payment test: ${method} ${url}`);
  };

  const app = createApp(pool, {
    config: {
      jwtSecret: TEST_SECRET,
      jwtTtlSeconds: 3600,
      isProduction: false,
      defaultTenantId: 1,
      defaultTenantSlug: 'docie-principal',
      paymentProvider: 'MERCADO_PAGO',
      mpSandboxMode: true,
      mpAccessToken: FAKE_MP_TOKEN,
      mpWebhookSecret: FAKE_WEBHOOK_SECRET,
      appPublicUrl: 'http://localhost:5173',
      paymentWebhookToleranceSeconds: 300,
    },
    rateLimits: { enabled: false },
    disableLocalUploads: true,
    fetcher: mockFetcher,
  });

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    const tenantIds = [tenantAId, tenantBId].filter(Boolean);
    const userIds = [userAdminA, userOpA, userAdminB].filter(Boolean);

    if (tenantIds.length > 0) {
      await pool.query(`DELETE FROM payment_webhook_events WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM payment_refunds WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM payment_attempts WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM payments WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM payment_provider_configs WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM order_status_history WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE tenant_id = ANY($1::int[]))`, [tenantIds]);
      await pool.query(`DELETE FROM orders WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM coupons WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM service_areas WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM menu_item_ingredients WHERE menu_item_id IN (SELECT id FROM menu_items WHERE tenant_id = ANY($1::int[]))`, [tenantIds]);
      await pool.query(`DELETE FROM menu_items WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM stock_movements WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM stock_items WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM store_settings WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM user_tenants WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM tenants WHERE id = ANY($1::int[])`, [tenantIds]);
    }
    if (userIds.length > 0) {
      await pool.query(`DELETE FROM users WHERE id = ANY($1::int[])`, [userIds]);
    }
    await pool.end();
  });

  // Setup tenants, users & products
  const slugA = `pay-pg-a-${uniqueSuffix}`;
  const slugB = `pay-pg-b-${uniqueSuffix}`;
  const tRes = await pool.query(
    `INSERT INTO tenants (slug, name, active)
     VALUES ($1, 'Loja Pay A', TRUE), ($2, 'Loja Pay B', TRUE)
     RETURNING id`,
    [slugA, slugB]
  );
  tenantAId = tRes.rows[0].id;
  tenantBId = tRes.rows[1].id;

  const pwHash = hashPassword('SenhaForte123!');
  const uRes = await pool.query(
    `INSERT INTO users (name, email, password_hash, role)
     VALUES ($1, $2, $3, 'ADMIN'), ($4, $5, $3, 'OPERATOR'), ($6, $7, $3, 'ADMIN')
     RETURNING id`,
    [
      'Admin Pay A',
      `adm-pay-a-${uniqueSuffix}@docie.test`,
      pwHash,
      'Op Pay A',
      `op-pay-a-${uniqueSuffix}@docie.test`,
      'Admin Pay B',
      `adm-pay-b-${uniqueSuffix}@docie.test`,
    ]
  );
  userAdminA = uRes.rows[0].id;
  userOpA = uRes.rows[1].id;
  userAdminB = uRes.rows[2].id;

  await pool.query(
    `INSERT INTO user_tenants (user_id, tenant_id, role, is_default)
     VALUES ($1, $2, 'ADMIN', TRUE), ($3, $2, 'OPERATOR', TRUE), ($4, $5, 'ADMIN', TRUE)`,
    [userAdminA, tenantAId, userOpA, userAdminB, tenantBId]
  );

  const tokenAdminA = signToken({ sub: userAdminA, name: 'Admin Pay A', role: 'ADMIN', tenantId: tenantAId }, 3600, TEST_SECRET);
  const tokenOpA = signToken({ sub: userOpA, name: 'Op Pay A', role: 'OPERATOR', tenantId: tenantAId }, 3600, TEST_SECRET);
  const tokenAdminB = signToken({ sub: userAdminB, name: 'Admin Pay B', role: 'ADMIN', tenantId: tenantBId }, 3600, TEST_SECRET);
  const headersAdminA = { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenAdminA}` };
  const headersOpA = { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOpA}` };
  const headersAdminB = { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenAdminB}` };

  const stockRes = await pool.query(
    `INSERT INTO stock_items (name, unit, quantity, min_quantity, unit_cost, allow_negative_stock, active, tenant_id)
     VALUES ('Chocolate Pay PG', 'kg', 2.000, 0.200, 50.00, FALSE, TRUE, $1) RETURNING id`,
    [tenantAId]
  );
  const stockId = stockRes.rows[0].id;

  const menuRes = await pool.query(
    `INSERT INTO menu_items (name, category, sale_price, prepared_quantity, available, tenant_id)
     VALUES ('Caixa Bombom Pay', 'Bombons', 100.00, 10, TRUE, $1) RETURNING id`,
    [tenantAId]
  );
  const menuId = menuRes.rows[0].id;

  await pool.query(
    `INSERT INTO menu_item_ingredients (menu_item_id, stock_item_id, quantity_required) VALUES ($1, $2, 0.500)`,
    [menuId, stockId]
  );

  // 1. Enable gateway in sandbox with configurable fees (never exposes secret tokens)
  const cfgRes = await fetch(`${baseUrl}/api/v1/admin/settings/payments`, {
    method: 'PUT',
    headers: headersAdminA,
    body: JSON.stringify({
      enabled: true,
      sandboxMode: true,
      pixEnabled: true,
      cardEnabled: true,
      checkoutExpirationMinutes: 30,
      feeConfig: { pixPct: 0.99, creditCardPct: 4.98, settlementDaysPix: 0 },
    }),
  });
  assert.equal(cfgRes.status, 200);
  const cfgBody = (await cfgRes.json()).paymentConfig;
  assert.equal(cfgBody.enabled, true);
  assert.equal(cfgBody.sandboxMode, true);
  assert.equal(cfgBody.credentialsConfigured, true);
  assert.equal(JSON.stringify(cfgBody).includes(FAKE_MP_TOKEN), false);

  // Create order 1 -> total R$ 100.00
  const order1Res = await fetch(`${baseUrl}/api/v1/orders?storeSlug=${slugA}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      customerName: 'Cliente Pagamento 1',
      customerPhone: '11999990001',
      fulfillmentType: 'PICKUP',
      paymentMethod: 'CARTAO',
      items: [{ menuItemId: menuId, quantity: 1 }],
    }),
  });
  assert.equal(order1Res.status, 201);
  const order1 = (await order1Res.json()).order;
  assert.equal(order1.payment_status, 'AGUARDANDO_PAGAMENTO');

  // 2. Create Checkout Pro session idempotently
  const sessKey = `sess-${uniqueSuffix}-1`;
  const [s1, s2] = await Promise.all([
    fetch(`${baseUrl}/api/v1/orders/${order1.order_code}/payment-session?storeSlug=${slugA}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': sessKey },
      body: JSON.stringify({}),
    }),
    fetch(`${baseUrl}/api/v1/orders/${order1.order_code}/payment-session?storeSlug=${slugA}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': sessKey },
      body: JSON.stringify({}),
    }),
  ]);
  const sStatuses = [s1.status, s2.status].sort((a, b) => a - b);
  assert.deepEqual(sStatuses, [200, 201]);
  assert.equal(mpMockState.createPrefCalls, 1);

  const sBody1 = await s1.json();
  const payment1Public = sBody1.payment;
  // Public session endpoint hides internalReference / providerPreferenceId
  assert.equal(payment1Public.internalReference, undefined);
  assert.equal(payment1Public.providerPreferenceId, undefined);
  assert.match(payment1Public.checkoutUrl, /^https:\/\/sandbox\.mercadopago\.com\.br\/checkout\/v1\/redirect/);
  assert.equal(payment1Public.status, 'AGUARDANDO_PAGAMENTO');

  // Admin detail exposes internalReference for backend audit
  const adminPay1Init = (
    await (
      await fetch(`${baseUrl}/api/v1/admin/payments/${payment1Public.id}`, { headers: headersAdminA })
    ).json()
  ).payment;
  assert.match(adminPay1Init.internalReference, /^payref_[a-f0-9]{24}$/);
  const payment1 = adminPay1Init;

  // 3. Invalid webhook signature is rejected (401)
  const badWebhookRes = await fetch(`${baseUrl}/api/v1/webhooks/payments/MERCADO_PAGO`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-request-id': 'bad-req-1',
      'x-signature': `ts=${Math.floor(Date.now() / 1000)},v1=${'a'.repeat(64)}`,
    },
    body: JSON.stringify({ id: 'evt-bad-1', type: 'payment', action: 'payment.updated', data: { id: '77001' } }),
  });
  assert.equal(badWebhookRes.status, 401);

  // 4. Signed webhook confirms payment via provider API (order.status remains PENDENTE; payment_status becomes APROVADO)
  const mpPayId1 = `mp_pay_${uniqueSuffix}_1`;
  mpMockState.paymentsById.set(mpPayId1, {
    id: mpPayId1,
    status: 'approved',
    status_detail: 'accredited',
    payment_type_id: 'credit_card',
    payment_method_id: 'visa',
    transaction_amount: 100.0,
    transaction_amount_refunded: 0,
    external_reference: payment1.internalReference,
    fee_details: [{ type: 'mercadopago_fee', fee_payer: 'collector', amount: 4.98 }],
    transaction_details: { net_received_amount: 95.02 },
    date_approved: '2026-12-17T11:00:00.000Z',
    date_last_updated: '2026-12-17T11:00:05.000Z',
    payer: { email: 'sigilo@cliente.com' },
  });

  // 3 concurrent duplicate deliveries with same event ID
  const evtId1 = `evt_${uniqueSuffix}_approved`;
  const whResults = await Promise.all(
    [1, 2, 3].map((i) =>
      fetch(`${baseUrl}/api/v1/webhooks/payments/MERCADO_PAGO`, {
        method: 'POST',
        headers: buildSignedHeaders({ dataId: mpPayId1, requestId: `req-dup-${i}` }),
        body: JSON.stringify({
          id: evtId1,
          type: 'payment',
          action: 'payment.updated',
          data: { id: mpPayId1 },
        }),
      })
    )
  );
  assert.equal(whResults.every((r) => r.status === 200), true);
  const whBodies = await Promise.all(whResults.map((r) => r.json()));
  assert.equal(whBodies.filter((b) => !b.duplicate).length, 1);
  assert.equal(whBodies.filter((b) => b.duplicate).length, 2);

  // Verify order tracking shows APROVADO payment while fulfillment order.status is still PENDENTE
  const track1 = (await (await fetch(`${baseUrl}/api/v1/orders/track/${order1.order_code}?storeSlug=${slugA}`)).json()).order;
  assert.equal(track1.payment_status, 'APROVADO');
  assert.equal(track1.status, 'PENDENTE');

  // Verify fee_amount and net_amount stored without secret/PII leakage
  const detailRes = await fetch(`${baseUrl}/api/v1/admin/payments/${payment1.id}`, { headers: headersOpA });
  assert.equal(detailRes.status, 200);
  const detailBody = await detailRes.json();
  assert.equal(detailBody.payment.feeAmount, 4.98);
  assert.equal(detailBody.payment.netAmount, 95.02);
  assert.equal(JSON.stringify(detailBody).includes('sigilo@cliente.com'), false);

  // 5. Out-of-order stale webhook ("in_process" timestamp earlier than approved) must be ignored
  mpMockState.paymentsById.set(mpPayId1, {
    ...mpMockState.paymentsById.get(mpPayId1),
    status: 'in_process',
    status_detail: 'pending_contingency',
    date_last_updated: '2026-12-17T10:59:00.000Z',
  });
  const staleRes = await fetch(`${baseUrl}/api/v1/webhooks/payments/MERCADO_PAGO`, {
    method: 'POST',
    headers: buildSignedHeaders({ dataId: mpPayId1, requestId: 'req-stale-1' }),
    body: JSON.stringify({
      id: `evt_${uniqueSuffix}_stale`,
      type: 'payment',
      action: 'payment.updated',
      data: { id: mpPayId1 },
    }),
  });
  assert.equal(staleRes.status, 200);
  const staleBody = await staleRes.json();
  assert.equal(staleBody.ignoredOutOfOrder, true);
  assert.equal(staleBody.payment.status, 'APROVADO');

  // 6. RBAC & Tenant Isolation & Partial/Full Refunds
  const opRefundRes = await fetch(`${baseUrl}/api/v1/admin/payments/${payment1.id}/refund`, {
    method: 'POST',
    headers: headersOpA,
    body: JSON.stringify({ amount: 40, reason: 'Operador não pode estornar' }),
  });
  assert.equal(opRefundRes.status, 403);

  const crossTenantPayRes = await fetch(`${baseUrl}/api/v1/admin/payments/${payment1.id}`, {
    headers: headersAdminB,
  });
  assert.equal(crossTenantPayRes.status, 404);

  const overRefundRes = await fetch(`${baseUrl}/api/v1/admin/payments/${payment1.id}/refund`, {
    method: 'POST',
    headers: headersAdminA,
    body: JSON.stringify({ amount: 150 }),
  });
  assert.equal(overRefundRes.status, 400);

  const partialRefundRes = await fetch(`${baseUrl}/api/v1/admin/payments/${payment1.id}/refund`, {
    method: 'POST',
    headers: { ...headersAdminA, 'Idempotency-Key': `ref-${uniqueSuffix}-40` },
    body: JSON.stringify({ amount: 40, reason: 'Item indisponível parcial' }),
  });
  assert.equal(partialRefundRes.status, 201);
  const partialBody = await partialRefundRes.json();
  assert.equal(partialBody.payment.status, 'ESTORNADO_PARCIAL');
  assert.equal(partialBody.payment.refundedAmount, 40);

  // Replay partial refund with same Idempotency-Key hits DB replay and does NOT call MP again
  const replayRefundRes = await fetch(`${baseUrl}/api/v1/admin/payments/${payment1.id}/refund`, {
    method: 'POST',
    headers: { ...headersAdminA, 'Idempotency-Key': `ref-${uniqueSuffix}-40` },
    body: JSON.stringify({ amount: 40 }),
  });
  assert.equal(replayRefundRes.status, 200);
  assert.equal((await replayRefundRes.json()).idempotentReplay, true);
  assert.equal(mpMockState.refundCalls.length, 1);

  // Remaining R$ 60 full refund transitions to ESTORNADO
  const fullRefundRes = await fetch(`${baseUrl}/api/v1/admin/payments/${payment1.id}/refund`, {
    method: 'POST',
    headers: headersAdminA,
    body: JSON.stringify({ reason: 'Estorno restante' }),
  });
  assert.equal(fullRefundRes.status, 201);
  const fullRefundBody = await fullRefundRes.json();
  assert.equal(fullRefundBody.payment.status, 'ESTORNADO');
  assert.equal(fullRefundBody.order.payment_status, 'ESTORNADO');

  // 7. Rejection -> Retry + Expiration -> Stock Return on Order 2
  const order2 = (
    await (
      await fetch(`${baseUrl}/api/v1/orders?storeSlug=${slugA}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerName: 'Cliente Expiracao',
          customerPhone: '11999990002',
          fulfillmentType: 'PICKUP',
          paymentMethod: 'PIX',
          items: [{ menuItemId: menuId, quantity: 1 }],
        }),
      })
    ).json()
  ).order;
  // Stock after order 1 (0.5) + order 2 (0.5) = 1.000
  assert.equal(Number((await pool.query(`SELECT quantity FROM stock_items WHERE id = $1`, [stockId])).rows[0].quantity), 1);

  const sess2Public = (
    await (
      await fetch(`${baseUrl}/api/v1/orders/${order2.order_code}/payment-session?storeSlug=${slugA}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
    ).json()
  ).payment;
  const sess2 = (
    await (
      await fetch(`${baseUrl}/api/v1/admin/payments/${sess2Public.id}`, { headers: headersAdminA })
    ).json()
  ).payment;

  const mpPayId2 = `mp_pay_${uniqueSuffix}_2`;
  mpMockState.paymentsById.set(mpPayId2, {
    id: mpPayId2,
    status: 'rejected',
    status_detail: 'cc_rejected_other_reason',
    transaction_amount: 100,
    external_reference: sess2.internalReference,
    date_last_updated: '2026-12-17T11:10:00.000Z',
  });
  const rejWh = await fetch(`${baseUrl}/api/v1/webhooks/payments/MERCADO_PAGO`, {
    method: 'POST',
    headers: buildSignedHeaders({ dataId: mpPayId2, requestId: 'req-rej-2' }),
    body: JSON.stringify({ id: `evt_${uniqueSuffix}_rej`, type: 'payment', action: 'payment.updated', data: { id: mpPayId2 } }),
  });
  assert.equal(rejWh.status, 200);
  assert.equal((await rejWh.json()).payment.status, 'RECUSADO');

  // Expired webhook on next session cancels still-pending order and returns 0.500 kg stock
  const sess2RetryPublic = (
    await (
      await fetch(`${baseUrl}/api/v1/orders/${order2.order_code}/payment-session?storeSlug=${slugA}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
    ).json()
  ).payment;
  const sess2Retry = (
    await (
      await fetch(`${baseUrl}/api/v1/admin/payments/${sess2RetryPublic.id}`, { headers: headersAdminA })
    ).json()
  ).payment;
  const mpPayId2Exp = `mp_pay_${uniqueSuffix}_2_exp`;
  mpMockState.paymentsById.set(mpPayId2Exp, {
    id: mpPayId2Exp,
    status: 'cancelled',
    status_detail: 'expired',
    transaction_amount: 100,
    external_reference: sess2Retry.internalReference,
    date_last_updated: '2026-12-17T11:45:00.000Z',
  });
  const expWh = await fetch(`${baseUrl}/api/v1/webhooks/payments/MERCADO_PAGO`, {
    method: 'POST',
    headers: buildSignedHeaders({ dataId: mpPayId2Exp, requestId: 'req-exp-2' }),
    body: JSON.stringify({ id: `evt_${uniqueSuffix}_exp`, type: 'payment', action: 'payment.updated', data: { id: mpPayId2Exp } }),
  });
  assert.equal(expWh.status, 200);
  assert.equal((await expWh.json()).payment.status, 'EXPIRADO');

  const track2 = (await (await fetch(`${baseUrl}/api/v1/orders/track/${order2.order_code}?storeSlug=${slugA}`)).json()).order;
  assert.equal(track2.status, 'CANCELADO');
  assert.equal(track2.payment_status, 'EXPIRADO');
  assert.equal(Number((await pool.query(`SELECT quantity FROM stock_items WHERE id = $1`, [stockId])).rows[0].quantity), 1.5);

  // 8. Cancel pending gateway payment via admin endpoint
  const order3 = (
    await (
      await fetch(`${baseUrl}/api/v1/orders?storeSlug=${slugA}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerName: 'Cliente Cancela Pay',
          customerPhone: '11999990003',
          fulfillmentType: 'PICKUP',
          paymentMethod: 'PIX',
          items: [{ menuItemId: menuId, quantity: 1 }],
        }),
      })
    ).json()
  ).order;
  const sess3 = (
    await (
      await fetch(`${baseUrl}/api/v1/orders/${order3.order_code}/payment-session?storeSlug=${slugA}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
    ).json()
  ).payment;
  const cancelPayRes = await fetch(`${baseUrl}/api/v1/admin/payments/${sess3.id}/cancel`, {
    method: 'POST',
    headers: headersAdminA,
    body: JSON.stringify({ reason: 'Cobrança cancelada manualmente' }),
  });
  assert.equal(cancelPayRes.status, 200);
  assert.equal((await cancelPayRes.json()).payment.status, 'CANCELADO');

  // 9. Hardening Regressions (Checklist fixes):
  // 9a. Cash orders cannot initiate online payment session via public endpoint
  const cashOrder = (
    await (
      await fetch(`${baseUrl}/api/v1/orders?storeSlug=${slugA}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerName: 'Cliente Dinheiro',
          customerPhone: '11999990004',
          fulfillmentType: 'PICKUP',
          paymentMethod: 'DINHEIRO',
          items: [{ menuItemId: menuId, quantity: 1 }],
        }),
      })
    ).json()
  ).order;
  const cashSessionRes = await fetch(
    `${baseUrl}/api/v1/orders/${cashOrder.order_code}/payment-session?storeSlug=${slugA}`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) }
  );
  assert.equal(cashSessionRes.status, 400);
  assert.equal((await cashSessionRes.json()).code, 'PAYMENT_METHOD_NOT_ONLINE');

  // 9b. Transient failure releases idempotency key so retry succeeds + concurrent requests without Idempotency-Key deduplicate
  const order4 = (
    await (
      await fetch(`${baseUrl}/api/v1/orders?storeSlug=${slugA}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerName: 'Cliente Concorrencia Sessao',
          customerPhone: '11999990005',
          fulfillmentType: 'PICKUP',
          paymentMethod: 'CARTAO',
          items: [{ menuItemId: menuId, quantity: 1 }],
        }),
      })
    ).json()
  ).order;
  const fixedRetryKey = `retry-fixed-${uniqueSuffix}`;
  mpMockState.failNextPrefCount = 1;
  const failedSessRes = await fetch(
    `${baseUrl}/api/v1/orders/${order4.order_code}/payment-session?storeSlug=${slugA}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': fixedRetryKey },
      body: JSON.stringify({}),
    }
  );
  assert.equal(failedSessRes.status, 502);

  // Retry with the exact same key now succeeds; simultaneous second call without key waits & reuses single preference
  const prefCallsBeforeConc = mpMockState.createPrefCalls;
  mpMockState.prefDelayMs = 60;
  const [concA, concB] = await Promise.all([
    fetch(`${baseUrl}/api/v1/orders/${order4.order_code}/payment-session?storeSlug=${slugA}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': fixedRetryKey },
      body: JSON.stringify({}),
    }),
    fetch(`${baseUrl}/api/v1/orders/${order4.order_code}/payment-session?storeSlug=${slugA}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    }),
  ]);
  mpMockState.prefDelayMs = 0;
  assert.equal([200, 201].includes(concA.status), true);
  assert.equal([200, 201].includes(concB.status), true);
  assert.equal(mpMockState.createPrefCalls - prefCallsBeforeConc, 1);
  const concBodyA = await concA.json();
  const concBodyB = await concB.json();
  assert.equal(concBodyA.payment.id, concBodyB.payment.id);
  assert.ok(concBodyA.payment.checkoutUrl);
  assert.ok(concBodyB.payment.checkoutUrl);

  // 9c. Webhook mode mismatch (live_mode=true against sandbox_mode=true) rejects and logs REJECTED
  const adminPay4 = (
    await (
      await fetch(`${baseUrl}/api/v1/admin/payments/${concBodyA.payment.id}`, { headers: headersAdminA })
    ).json()
  ).payment;
  const mpPayId4 = `mp_pay_${uniqueSuffix}_4`;
  mpMockState.paymentsById.set(mpPayId4, {
    id: mpPayId4,
    status: 'approved',
    status_detail: 'accredited',
    transaction_amount: 100,
    external_reference: adminPay4.internalReference,
    date_last_updated: '2026-12-17T12:00:00.000Z',
  });
  const liveMismatchRes = await fetch(`${baseUrl}/api/v1/webhooks/payments/MERCADO_PAGO`, {
    method: 'POST',
    headers: buildSignedHeaders({ dataId: mpPayId4, requestId: 'req-live-mismatch' }),
    body: JSON.stringify({
      id: `evt_${uniqueSuffix}_livemismatch`,
      type: 'payment',
      action: 'payment.updated',
      live_mode: true,
      data: { id: mpPayId4 },
    }),
  });
  assert.equal(liveMismatchRes.status, 400);
  assert.equal((await liveMismatchRes.json()).code, 'WEBHOOK_MODE_MISMATCH');
  const rejectedEvtRow = await pool.query(
    `SELECT processing_status FROM payment_webhook_events WHERE external_event_id = $1`,
    [`evt_${uniqueSuffix}_livemismatch`]
  );
  assert.equal(rejectedEvtRow.rows[0]?.processing_status, 'REJECTED');

  // 9d. syncPaymentStatus rejects foreign providerPaymentId (external_reference mismatch)
  const syncForeignRes = await fetch(`${baseUrl}/api/v1/admin/payments/${concBodyA.payment.id}/sync`, {
    method: 'POST',
    headers: headersOpA,
    body: JSON.stringify({ providerPaymentId: mpPayId1 }),
  });
  assert.equal(syncForeignRes.status, 409);
  assert.equal((await syncForeignRes.json()).code, 'PAYMENT_REFERENCE_MISMATCH');

  // 9e. Late expiration of older attempt does NOT overwrite already approved order or cancel order/return stock
  await pool.query(`UPDATE payments SET expires_at = NOW() - INTERVAL '2 minutes' WHERE id = $1`, [
    adminPay4.id,
  ]);
  const sess4NewPublic = (
    await (
      await fetch(`${baseUrl}/api/v1/orders/${order4.order_code}/payment-session?storeSlug=${slugA}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
    ).json()
  ).payment;
  assert.notEqual(sess4NewPublic.id, adminPay4.id);
  const adminPay4New = (
    await (
      await fetch(`${baseUrl}/api/v1/admin/payments/${sess4NewPublic.id}`, { headers: headersAdminA })
    ).json()
  ).payment;
  const mpPayId4New = `mp_pay_${uniqueSuffix}_4new`;
  mpMockState.paymentsById.set(mpPayId4New, {
    id: mpPayId4New,
    status: 'approved',
    status_detail: 'accredited',
    transaction_amount: 100,
    external_reference: adminPay4New.internalReference,
    date_last_updated: '2026-12-17T12:05:00.000Z',
  });
  const approve4NewRes = await fetch(`${baseUrl}/api/v1/webhooks/payments/MERCADO_PAGO`, {
    method: 'POST',
    headers: buildSignedHeaders({ dataId: mpPayId4New, requestId: 'req-4new-ok' }),
    body: JSON.stringify({
      id: `evt_${uniqueSuffix}_4new_ok`,
      type: 'payment',
      action: 'payment.updated',
      live_mode: false,
      data: { id: mpPayId4New },
    }),
  });
  assert.equal(approve4NewRes.status, 200);

  // Now old attempt arrives as expired -> only old payment becomes EXPIRADO; order remains PENDENTE + APROVADO
  const mpPayId4OldExp = `mp_pay_${uniqueSuffix}_4old_exp`;
  mpMockState.paymentsById.set(mpPayId4OldExp, {
    id: mpPayId4OldExp,
    status: 'cancelled',
    status_detail: 'expired',
    transaction_amount: 100,
    external_reference: adminPay4.internalReference,
    date_last_updated: '2026-12-17T12:06:00.000Z',
  });
  const lateExpOldRes = await fetch(`${baseUrl}/api/v1/webhooks/payments/MERCADO_PAGO`, {
    method: 'POST',
    headers: buildSignedHeaders({ dataId: mpPayId4OldExp, requestId: 'req-4old-exp' }),
    body: JSON.stringify({
      id: `evt_${uniqueSuffix}_4old_exp`,
      type: 'payment',
      action: 'payment.updated',
      live_mode: false,
      data: { id: mpPayId4OldExp },
    }),
  });
  assert.equal(lateExpOldRes.status, 200);
  const lateExpBody = await lateExpOldRes.json();
  assert.equal(lateExpBody.payment.status, 'EXPIRADO');
  const order4AfterLateExp = (
    await (await fetch(`${baseUrl}/api/v1/orders/track/${order4.order_code}?storeSlug=${slugA}`)).json()
  ).order;
  assert.equal(order4AfterLateExp.status, 'PENDENTE');
  assert.equal(order4AfterLateExp.payment_status, 'APROVADO');

  // 9f. Concurrent partial refunds (2 × R$ 60 on R$ 100) only allow 1 through without exceeding balance
  const refundCallsBeforeConc = mpMockState.refundCalls.length;
  mpMockState.refundDelayMs = 60;
  const [concRef1, concRef2] = await Promise.all([
    fetch(`${baseUrl}/api/v1/admin/payments/${adminPay4New.id}/refund`, {
      method: 'POST',
      headers: { ...headersAdminA, 'Idempotency-Key': `conc-ref-a-${uniqueSuffix}` },
      body: JSON.stringify({ amount: 60, reason: 'Concorrente A' }),
    }),
    fetch(`${baseUrl}/api/v1/admin/payments/${adminPay4New.id}/refund`, {
      method: 'POST',
      headers: { ...headersAdminA, 'Idempotency-Key': `conc-ref-b-${uniqueSuffix}` },
      body: JSON.stringify({ amount: 60, reason: 'Concorrente B' }),
    }),
  ]);
  mpMockState.refundDelayMs = 0;
  const refStatuses = [concRef1.status, concRef2.status].sort((a, b) => a - b);
  assert.deepEqual(refStatuses, [201, 400]);
  assert.equal(mpMockState.refundCalls.length - refundCallsBeforeConc, 1);
  const sumRefundRows = await pool.query(
    `SELECT COALESCE(SUM(amount), 0) AS total FROM payment_refunds WHERE payment_id = $1 AND status = 'APPROVED'`,
    [adminPay4New.id]
  );
  assert.equal(Number(sumRefundRows.rows[0].total), 60);

  // 9g. Cancelling an order whose payment is already paid/partially refunded preserves payment_status
  const cancelPaidOrderRes = await fetch(`${baseUrl}/api/v1/admin/orders/${order4.id}/cancel`, {
    method: 'POST',
    headers: headersAdminA,
    body: JSON.stringify({ reason: 'Cliente desistiu após pagamento' }),
  });
  assert.equal(cancelPaidOrderRes.status, 200);
  const cancelledOrder4 = (await cancelPaidOrderRes.json()).order;
  assert.equal(cancelledOrder4.status, 'CANCELADO');
  assert.equal(cancelledOrder4.payment_status, 'ESTORNADO_PARCIAL');

  // 10. Audit hygiene: NO secret credentials stored in payment_attempts or payment_webhook_events
  const leaksAttempts = await pool.query(
    `SELECT id FROM payment_attempts
     WHERE tenant_id = $1 AND (error_message ILIKE $2 OR sanitized_meta_json::text ILIKE $2 OR sanitized_meta_json::text ILIKE $3)`,
    [tenantAId, `%${FAKE_MP_TOKEN}%`, `%${FAKE_WEBHOOK_SECRET}%`]
  );
  assert.equal(leaksAttempts.rows.length, 0);
  const leaksWebhooks = await pool.query(
    `SELECT id FROM payment_webhook_events
     WHERE sanitized_payload_json::text ILIKE $1 OR sanitized_payload_json::text ILIKE $2`,
    [`%${FAKE_MP_TOKEN}%`, `%${FAKE_WEBHOOK_SECRET}%`]
  );
  assert.equal(leaksWebhooks.rows.length, 0);
});
