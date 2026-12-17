import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import test from 'node:test';

import { createApp } from '../src/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { createPool } from '../src/db/pool.js';
import { hashPassword } from '../src/services/authService.js';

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

const TEST_SECRET = 'pg-e2e-full-journey-secret-32-plus-chars!';
const FAKE_MP_TOKEN = 'TEST-E2E-MP-TOKEN-DO-NOT-LOG';
const FAKE_WEBHOOK_SECRET = 'mp-e2e-webhook-secret-do-not-log';

function buildSignedWebhookHeaders({ dataId, requestId, ts = Math.floor(Date.now() / 1000), secret = FAKE_WEBHOOK_SECRET }) {
  const manifest = `id:${String(dataId).toLowerCase()};request-id:${requestId};ts:${ts};`;
  const v1 = crypto.createHmac('sha256', secret).update(manifest).digest('hex');
  return {
    'Content-Type': 'application/json',
    'x-request-id': requestId,
    'x-signature': `ts=${ts},v1=${v1}`,
  };
}

test('E2E PostgreSQL: 10 jornadas completas (login -> produto -> compra -> sandbox -> webhook -> fila -> status -> estoque -> estorno -> tenant isolation + relatórios)', {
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
  let userMgrA = null;
  let userOpA = null;
  let userAdminB = null;

  const mpMock = {
    prefSeq: 100,
    refundSeq: 900,
    paymentsById: new Map(),
  };

  const mockFetcher = async (url, init = {}) => {
    const parsed = new URL(url);
    const method = String(init.method || 'GET').toUpperCase();
    const body = init.body ? JSON.parse(init.body) : {};

    if (parsed.hostname === 'api.mercadopago.com' && parsed.pathname === '/checkout/preferences' && method === 'POST') {
      const prefId = `pref_e2e_${++mpMock.prefSeq}_${uniqueSuffix}`;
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

    const payMatch = parsed.pathname.match(/^\/v1\/payments\/([^/]+)$/);
    if (parsed.hostname === 'api.mercadopago.com' && payMatch && method === 'GET') {
      const mpPayId = decodeURIComponent(payMatch[1]);
      const record = mpMock.paymentsById.get(mpPayId);
      if (!record) {
        return { ok: false, status: 404, async text() { return JSON.stringify({ message: 'Not found' }); } };
      }
      return { ok: true, status: 200, async text() { return JSON.stringify(record); } };
    }

    const refundMatch = parsed.pathname.match(/^\/v1\/payments\/([^/]+)\/refunds$/);
    if (parsed.hostname === 'api.mercadopago.com' && refundMatch && method === 'POST') {
      const mpPayId = decodeURIComponent(refundMatch[1]);
      return {
        ok: true,
        status: 201,
        async text() {
          return JSON.stringify({
            id: ++mpMock.refundSeq,
            payment_id: mpPayId,
            amount: body.amount,
            status: 'approved',
            refund_mode: 'standard',
          });
        },
      };
    }

    throw new Error(`Unexpected external fetch in E2E test: ${method} ${url}`);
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
    disableRequestLogs: true,
    fetcher: mockFetcher,
  });

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await pool.query(
      `DELETE FROM payment_webhook_events WHERE external_event_id = $1`,
      [`evt_bad_${uniqueSuffix}`]
    );
    const tenantIds = [tenantAId, tenantBId].filter(Boolean);
    const userIds = [userAdminA, userMgrA, userOpA, userAdminB].filter(Boolean);

    if (tenantIds.length > 0) {
      await pool.query(`DELETE FROM external_integration_logs WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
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
      await pool.query(`DELETE FROM menu_categories WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM stock_movements WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM stock_items WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM store_settings WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM user_tenants WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      if (userIds.length > 0) {
        await pool.query(`DELETE FROM user_tenants WHERE user_id = ANY($1::int[])`, [userIds]);
      }
      await pool.query(`DELETE FROM tenants WHERE id = ANY($1::int[])`, [tenantIds]);
    }
    if (userIds.length > 0) {
      await pool.query(`DELETE FROM users WHERE id = ANY($1::int[])`, [userIds]);
    }
    await pool.end();
  });

  // Provision Tenants A and B + Users
  const slugA = `e2e-loja-a-${uniqueSuffix}`;
  const slugB = `e2e-loja-b-${uniqueSuffix}`;
  const tRes = await pool.query(
    `INSERT INTO tenants (slug, name, active)
     VALUES ($1, 'Confeitaria E2E A', TRUE), ($2, 'Confeitaria E2E B', TRUE)
     RETURNING id`,
    [slugA, slugB]
  );
  tenantAId = tRes.rows[0].id;
  tenantBId = tRes.rows[1].id;

  const emailA = `adm-e2e-a-${uniqueSuffix}@docie.test`;
  const emailMgrA = `mgr-e2e-a-${uniqueSuffix}@docie.test`;
  const emailOpA = `op-e2e-a-${uniqueSuffix}@docie.test`;
  const emailB = `adm-e2e-b-${uniqueSuffix}@docie.test`;
  const passwordPlain = 'DocieE2E#2026!';
  const pwHash = hashPassword(passwordPlain);

  const uRes = await pool.query(
    `INSERT INTO users (name, email, password_hash, role)
     VALUES ('Gestor E2E A', $1, $2, 'ADMIN'),
            ('Gerente E2E A', $3, $2, 'MANAGER'),
            ('Operador E2E A', $4, $2, 'OPERATOR'),
            ('Gestor E2E B', $5, $2, 'ADMIN')
     RETURNING id`,
    [emailA, pwHash, emailMgrA, emailOpA, emailB]
  );
  userAdminA = uRes.rows[0].id;
  userMgrA = uRes.rows[1].id;
  userOpA = uRes.rows[2].id;
  userAdminB = uRes.rows[3].id;

  await pool.query(
    `INSERT INTO user_tenants (user_id, tenant_id, role, is_default)
     VALUES ($1, $2, 'ADMIN', TRUE),
            ($3, $2, 'MANAGER', TRUE),
            ($4, $2, 'OPERATOR', TRUE),
            ($5, $6, 'ADMIN', TRUE)`,
    [userAdminA, tenantAId, userMgrA, userOpA, userAdminB, tenantBId]
  );

  // JORNADA 1: Login administrativo
  const loginARes = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: emailA, password: passwordPlain, tenantId: tenantAId }),
  });
  assert.equal(loginARes.status, 200);
  const loginABody = await loginARes.json();
  assert.ok(loginABody.token);
  assert.equal(loginABody.user.tenantId, tenantAId);
  const headersAdminA = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${loginABody.token}`,
  };

  const meARes = await fetch(`${baseUrl}/api/v1/auth/me`, { headers: headersAdminA });
  assert.equal(meARes.status, 200);
  assert.equal((await meARes.json()).user.email, emailA);

  const loginBRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: emailB, password: passwordPlain, tenantId: tenantBId }),
  });
  assert.equal(loginBRes.status, 200);
  const headersAdminB = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${(await loginBRes.json()).token}`,
  };

  // Configura gateway de pagamento sandbox no Tenant A
  const payCfgRes = await fetch(`${baseUrl}/api/v1/admin/settings/payments`, {
    method: 'PUT',
    headers: headersAdminA,
    body: JSON.stringify({
      enabled: true,
      sandboxMode: true,
      pixEnabled: true,
      cardEnabled: true,
      checkoutExpirationMinutes: 30,
    }),
  });
  assert.equal(payCfgRes.status, 200);

  // Configura bairro de entrega no Tenant A
  const areaRes = await fetch(`${baseUrl}/api/v1/admin/service-areas`, {
    method: 'POST',
    headers: headersAdminA,
    body: JSON.stringify({
      neighborhood: `Pinheiros E2E ${uniqueSuffix}`,
      city: 'São Paulo',
      deliveryFee: 12.0,
      estimatedMinutes: 35,
      active: true,
    }),
  });
  assert.equal(areaRes.status, 201);
  const serviceAreaId = (await areaRes.json()).area.id;

  // JORNADA 2: Cadastro de insumo + produto com receita e publicação na vitrine pública
  const stockCreateRes = await fetch(`${baseUrl}/api/v1/admin/stock`, {
    method: 'POST',
    headers: headersAdminA,
    body: JSON.stringify({
      name: `Chocolate Belga E2E ${uniqueSuffix}`,
      sku: `SKU-E2E-${uniqueSuffix}`,
      category: 'Ingredientes',
      unit: 'kg',
      quantity: 5.0,
      minQuantity: 1.0,
      unitCost: 40.0,
      allowNegativeStock: false,
    }),
  });
  assert.equal(stockCreateRes.status, 201);
  const stockItem = (await stockCreateRes.json()).item;
  assert.equal(Number(stockItem.quantity), 5);

  const menuCreateRes = await fetch(`${baseUrl}/api/v1/admin/menu`, {
    method: 'POST',
    headers: headersAdminA,
    body: JSON.stringify({
      name: `Bolo E2E ${uniqueSuffix}`,
      category: 'Bolos',
      description: 'Bolo artesanal de chocolate',
      salePrice: 120.0,
      preparedQuantity: 5,
      inventoryMode: 'HYBRID',
      available: true,
      ingredients: [{ stockItemId: stockItem.id, quantityRequired: 0.5 }],
    }),
  });
  assert.equal(menuCreateRes.status, 201);
  const menuItem = (await menuCreateRes.json()).item;

  const publicMenuRes = await fetch(`${baseUrl}/api/v1/menu?storeSlug=${slugA}`);
  assert.equal(publicMenuRes.status, 200);
  const publicMenu = (await publicMenuRes.json()).items;
  assert.equal(publicMenu.some((item) => item.id === menuItem.id), true);

  // JORNADA 3: Compra do cliente com Idempotency-Key + consulta de rastreio
  const order1Res = await fetch(`${baseUrl}/api/v1/orders?storeSlug=${slugA}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': `e2e-order-1-${uniqueSuffix}`,
    },
    body: JSON.stringify({
      customerName: 'Maria Cliente E2E',
      customerPhone: '11988887777',
      customerEmail: 'sigilo-e2e@cliente.test',
      fulfillmentType: 'DELIVERY',
      serviceAreaId,
      addressStreet: 'Rua dos Pinheiros Sigilo',
      addressNumber: '123',
      paymentMethod: 'CARTAO',
      items: [{ menuItemId: menuItem.id, quantity: 2 }],
    }),
  });
  assert.equal(order1Res.status, 201);
  const order1 = (await order1Res.json()).order;
  assert.equal(Number(order1.total), 252); // 2 * 120 + 12 frete
  assert.equal(order1.status, 'PENDENTE');

  const track1Res = await fetch(`${baseUrl}/api/v1/orders/track/${order1.order_code}?storeSlug=${slugA}`);
  assert.equal(track1Res.status, 200);

  // JORNADA 4: Criação de sessão de pagamento sandbox (Checkout Pro)
  const paySession1Res = await fetch(
    `${baseUrl}/api/v1/orders/${order1.order_code}/payment-session?storeSlug=${slugA}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': `e2e-pay-1-${uniqueSuffix}`,
      },
      body: JSON.stringify({}),
    }
  );
  assert.equal(paySession1Res.status, 201);
  const pay1Public = (await paySession1Res.json()).payment;
  assert.match(pay1Public.checkoutUrl, /^https:\/\/sandbox\.mercadopago\.com\.br/);

  const pay1Admin = (
    await (
      await fetch(`${baseUrl}/api/v1/admin/payments/${pay1Public.id}`, { headers: headersAdminA })
    ).json()
  ).payment;

  // Simula assinatura inválida (deve retornar 401 e alimentar alerta de webhook rejeitado)
  const badWebhookRes = await fetch(`${baseUrl}/api/v1/webhooks/payments/MERCADO_PAGO`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-request-id': `e2e-bad-wh-${uniqueSuffix}`,
      'x-signature': `ts=${Math.floor(Date.now() / 1000)},v1=${'0'.repeat(64)}`,
    },
    body: JSON.stringify({ id: `evt_bad_${uniqueSuffix}`, type: 'payment', action: 'payment.updated', data: { id: '999999' } }),
  });
  assert.equal(badWebhookRes.status, 401);

  // JORNADA 5: Confirmação por webhook assinado
  const mpPayId1 = `mp_e2e_1_${uniqueSuffix}`;
  mpMock.paymentsById.set(mpPayId1, {
    id: mpPayId1,
    status: 'approved',
    status_detail: 'accredited',
    payment_type_id: 'credit_card',
    payment_method_id: 'master',
    transaction_amount: 252.0,
    transaction_amount_refunded: 0,
    external_reference: pay1Admin.internalReference,
    fee_details: [{ type: 'mercadopago_fee', fee_payer: 'collector', amount: 10.0 }],
    transaction_details: { net_received_amount: 242.0 },
    date_approved: '2026-12-17T12:00:00.000Z',
    date_last_updated: '2026-12-17T12:00:05.000Z',
  });

  const wh1Res = await fetch(`${baseUrl}/api/v1/webhooks/payments/MERCADO_PAGO`, {
    method: 'POST',
    headers: buildSignedWebhookHeaders({ dataId: mpPayId1, requestId: `e2e-wh-1-${uniqueSuffix}` }),
    body: JSON.stringify({
      id: `evt_e2e_1_${uniqueSuffix}`,
      type: 'payment',
      action: 'payment.updated',
      data: { id: mpPayId1 },
    }),
  });
  assert.equal(wh1Res.status, 200);

  const track1Paid = (
    await (await fetch(`${baseUrl}/api/v1/orders/track/${order1.order_code}?storeSlug=${slugA}`)).json()
  ).order;
  assert.equal(track1Paid.payment_status, 'APROVADO');

  // JORNADA 6: Pedido visível na fila operacional do admin
  const queueRes = await fetch(`${baseUrl}/api/v1/admin/orders`, { headers: headersAdminA });
  assert.equal(queueRes.status, 200);
  const queueOrders = (await queueRes.json()).orders;
  assert.equal(queueOrders.some((o) => o.id === order1.id), true);

  // JORNADA 7: Atualização de status na fila operacional até ENTREGUE + trilha de auditoria
  for (const nextStatus of ['CONFIRMADO', 'EM_PREPARO', 'SAIU_ENTREGA', 'ENTREGUE']) {
    const stRes = await fetch(`${baseUrl}/api/v1/admin/orders/${order1.id}/status`, {
      method: 'PATCH',
      headers: headersAdminA,
      body: JSON.stringify({ status: nextStatus, reason: `Transição E2E para ${nextStatus}` }),
    });
    assert.equal(stRes.status, 200);
    assert.equal((await stRes.json()).order.status, nextStatus);
  }

  const histRes = await fetch(`${baseUrl}/api/v1/admin/orders/${order1.id}/history`, {
    headers: headersAdminA,
  });
  assert.equal(histRes.status, 200);
  const histStatuses = (await histRes.json()).history.map((h) => h.to_status);
  assert.deepEqual(histStatuses, ['PENDENTE', 'CONFIRMADO', 'EM_PREPARO', 'SAIU_ENTREGA', 'ENTREGUE']);

  // JORNADA 8: Baixa de estoque verificada (5.0 - 2 * 0.5 = 4.0) e movimento ORDER_DEDUCTION
  const stockAfterOrder1Res = await fetch(`${baseUrl}/api/v1/admin/stock`, { headers: headersAdminA });
  assert.equal(stockAfterOrder1Res.status, 200);
  const updatedStock1 = (await stockAfterOrder1Res.json()).items.find((s) => s.id === stockItem.id);
  assert.equal(Number(updatedStock1.quantity), 4);

  const movRes = await fetch(`${baseUrl}/api/v1/admin/stock/${stockItem.id}/movements`, {
    headers: headersAdminA,
  });
  assert.equal(movRes.status, 200);
  const movements = (await movRes.json()).movements;
  assert.equal(
    movements.some((m) => m.movement_type === 'ORDER_DEDUCTION' && Number(m.quantity_delta) === -1),
    true
  );

  // JORNADA 9: Segundo pedido pago -> confirmação (baixa) -> cancelamento (retorno estoque) -> estorno (refund)
  const order2Res = await fetch(`${baseUrl}/api/v1/orders?storeSlug=${slugA}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': `e2e-order-2-${uniqueSuffix}`,
    },
    body: JSON.stringify({
      customerName: 'Cliente Estorno E2E',
      customerPhone: '11977776666',
      fulfillmentType: 'PICKUP',
      paymentMethod: 'CARTAO',
      items: [{ menuItemId: menuItem.id, quantity: 1 }],
    }),
  });
  assert.equal(order2Res.status, 201);
  const order2 = (await order2Res.json()).order;

  const paySession2Res = await fetch(
    `${baseUrl}/api/v1/orders/${order2.order_code}/payment-session?storeSlug=${slugA}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': `e2e-pay-2-${uniqueSuffix}`,
      },
      body: JSON.stringify({}),
    }
  );
  assert.equal(paySession2Res.status, 201);
  const pay2Id = (await paySession2Res.json()).payment.id;
  const pay2Admin = (
    await (await fetch(`${baseUrl}/api/v1/admin/payments/${pay2Id}`, { headers: headersAdminA })).json()
  ).payment;

  const mpPayId2 = `mp_e2e_2_${uniqueSuffix}`;
  mpMock.paymentsById.set(mpPayId2, {
    id: mpPayId2,
    status: 'approved',
    status_detail: 'accredited',
    payment_type_id: 'pix',
    payment_method_id: 'pix',
    transaction_amount: 120.0,
    transaction_amount_refunded: 0,
    external_reference: pay2Admin.internalReference,
    date_approved: '2026-12-17T12:10:00.000Z',
    date_last_updated: '2026-12-17T12:10:05.000Z',
  });

  const wh2Res = await fetch(`${baseUrl}/api/v1/webhooks/payments/MERCADO_PAGO`, {
    method: 'POST',
    headers: buildSignedWebhookHeaders({ dataId: mpPayId2, requestId: `e2e-wh-2-${uniqueSuffix}` }),
    body: JSON.stringify({
      id: `evt_e2e_2_${uniqueSuffix}`,
      type: 'payment',
      action: 'payment.updated',
      data: { id: mpPayId2 },
    }),
  });
  assert.equal(wh2Res.status, 200);

  // Confirma pedido 2 (baixa para 3.5)
  const confirm2Res = await fetch(`${baseUrl}/api/v1/admin/orders/${order2.id}/status`, {
    method: 'PATCH',
    headers: headersAdminA,
    body: JSON.stringify({ status: 'CONFIRMADO' }),
  });
  assert.equal(confirm2Res.status, 200);

  const stockAfterConfirm2 = (
    await (await fetch(`${baseUrl}/api/v1/admin/stock`, { headers: headersAdminA })).json()
  ).items.find((s) => s.id === stockItem.id);
  assert.equal(Number(stockAfterConfirm2.quantity), 3.5);

  // Cancela pedido 2 (estoque retorna para 4.0) e realiza estorno
  const cancel2Res = await fetch(`${baseUrl}/api/v1/admin/orders/${order2.id}/cancel`, {
    method: 'POST',
    headers: headersAdminA,
    body: JSON.stringify({ reason: 'Desistência cliente E2E' }),
  });
  assert.equal(cancel2Res.status, 200);
  assert.equal((await cancel2Res.json()).order.status, 'CANCELADO');

  const stockAfterCancel2 = (
    await (await fetch(`${baseUrl}/api/v1/admin/stock`, { headers: headersAdminA })).json()
  ).items.find((s) => s.id === stockItem.id);
  assert.equal(Number(stockAfterCancel2.quantity), 4);

  const refund2Res = await fetch(`${baseUrl}/api/v1/admin/payments/${pay2Id}/refund`, {
    method: 'POST',
    headers: {
      ...headersAdminA,
      'Idempotency-Key': `e2e-refund-2-${uniqueSuffix}`,
    },
    body: JSON.stringify({ reason: 'Estorno integral E2E' }),
  });
  assert.equal(refund2Res.status, 201);
  const refund2Body = await refund2Res.json();
  assert.equal(refund2Body.payment.status, 'ESTORNADO');

  // Registra evento de falha de webhook vinculado ao Tenant A para testar alertas de observabilidade
  await pool.query(
    `INSERT INTO payment_webhook_events (
       tenant_id, provider, event_key, external_event_id, external_resource_id,
       request_id, topic, action, signature_valid, processing_status, error_message
     ) VALUES ($1, 'MERCADO_PAGO', $2, $3, $4, $5, 'payment', 'payment.updated', TRUE, 'FAILED', 'Timeout simulado ao reconciliar webhook')`,
    [
      tenantAId,
      `failed-e2e-${uniqueSuffix}`,
      `evt_fail_${uniqueSuffix}`,
      mpPayId2,
      `req_fail_${uniqueSuffix}`,
    ]
  );

  // Relatórios, CSV (sem PII) e Observabilidade no Tenant A
  const [dashRes, salesRepRes, prodRepRes, stockRepRes, csvSalesRes, obsRes] = await Promise.all([
    fetch(`${baseUrl}/api/v1/admin/dashboard?preset=30d`, { headers: headersAdminA }),
    fetch(`${baseUrl}/api/v1/admin/reports/sales?preset=30d`, { headers: headersAdminA }),
    fetch(`${baseUrl}/api/v1/admin/reports/products?preset=30d`, { headers: headersAdminA }),
    fetch(`${baseUrl}/api/v1/admin/reports/stock?preset=30d`, { headers: headersAdminA }),
    fetch(`${baseUrl}/api/v1/admin/reports/export?type=sales&preset=30d`, { headers: headersAdminA }),
    fetch(`${baseUrl}/api/v1/admin/observability`, { headers: headersAdminA }),
  ]);

  assert.equal(dashRes.status, 200);
  const dashBody = await dashRes.json();
  assert.equal(dashBody.revenue.active_orders_count, 1);
  assert.equal(dashBody.cancelledOrdersCount, 1);
  assert.equal(dashBody.averageTicket, 252);

  assert.equal(salesRepRes.status, 200);
  const salesBody = await salesRepRes.json();
  assert.equal(salesBody.summary.totalRevenue, 252);
  assert.equal(salesBody.summary.averageTicket, 252);
  assert.equal(salesBody.summary.cancelledOrdersCount, 1);
  assert.equal(salesBody.summary.cancellationRate, 50);

  assert.equal(prodRepRes.status, 200);
  const prodBody = await prodRepRes.json();
  assert.equal(prodBody.items.length, 1);
  assert.equal(prodBody.items[0].quantitySold, 2);
  assert.equal(prodBody.items[0].grossRevenue, 240);

  assert.equal(stockRepRes.status, 200);
  const stockRepBody = await stockRepRes.json();
  assert.equal(stockRepBody.items.some((s) => s.id === stockItem.id && s.quantity === 4), true);

  assert.equal(csvSalesRes.status, 200);
  assert.match(csvSalesRes.headers.get('content-type') || '', /^text\/csv/i);
  assert.match(csvSalesRes.headers.get('content-disposition') || '', /attachment; filename="/i);
  const csvBuf = Buffer.from(await csvSalesRes.arrayBuffer());
  assert.deepEqual([...csvBuf.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  const csvText = csvBuf.toString('utf8');
  assert.equal(csvText.includes(order1.order_code), true);
  // CSV nunca expõe telefone, email ou endereço do cliente
  assert.equal(csvText.includes('11988887777'), false);
  assert.equal(csvText.includes('sigilo-e2e@cliente.test'), false);
  assert.equal(csvText.includes('Rua dos Pinheiros Sigilo'), false);

  assert.equal(obsRes.status, 200);
  const obsBody = await obsRes.json();
  assert.ok(obsBody.http.totalRequests >= 10);
  assert.equal(typeof obsBody.http.latencyMs.p95, 'number');
  assert.ok(obsBody.webhookAlerts.paymentWebhookFailures.length >= 1);

  // RBAC: OPERATOR bloqueado em /reports/* e /observability; MANAGER acessa /reports/* mas não /observability
  const [loginMgrRes, loginOpRes] = await Promise.all([
    fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: emailMgrA, password: passwordPlain, tenantId: tenantAId }),
    }),
    fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: emailOpA, password: passwordPlain, tenantId: tenantAId }),
    }),
  ]);
  assert.equal(loginMgrRes.status, 200);
  assert.equal(loginOpRes.status, 200);
  const headersMgrA = { Authorization: `Bearer ${(await loginMgrRes.json()).token}` };
  const headersOpA = { Authorization: `Bearer ${(await loginOpRes.json()).token}` };

  const [opSalesRes, opCsvRes, opObsRes, mgrSalesRes, mgrCsvRes, mgrObsRes] = await Promise.all([
    fetch(`${baseUrl}/api/v1/admin/reports/sales?preset=30d`, { headers: headersOpA }),
    fetch(`${baseUrl}/api/v1/admin/reports/export?type=sales`, { headers: headersOpA }),
    fetch(`${baseUrl}/api/v1/admin/observability`, { headers: headersOpA }),
    fetch(`${baseUrl}/api/v1/admin/reports/sales?preset=30d`, { headers: headersMgrA }),
    fetch(`${baseUrl}/api/v1/admin/reports/export?type=sales`, { headers: headersMgrA }),
    fetch(`${baseUrl}/api/v1/admin/observability`, { headers: headersMgrA }),
  ]);
  assert.equal(opSalesRes.status, 403);
  assert.equal(opCsvRes.status, 403);
  assert.equal(opObsRes.status, 403);
  assert.equal(mgrSalesRes.status, 200);
  assert.equal(mgrCsvRes.status, 200);
  assert.equal(mgrObsRes.status, 403);

  // JORNADA 10: Isolamento estrito de Tenant B (não enxerga nem altera dados, relatórios ou métricas HTTP do Tenant A)
  const [ordersBRes, salesBRes, csvBRes, obsBRes, crossOrderRes, crossStockRes] = await Promise.all([
    fetch(`${baseUrl}/api/v1/admin/orders`, { headers: headersAdminB }),
    fetch(`${baseUrl}/api/v1/admin/reports/sales?preset=30d`, { headers: headersAdminB }),
    fetch(`${baseUrl}/api/v1/admin/reports/export?type=sales&preset=30d`, { headers: headersAdminB }),
    fetch(`${baseUrl}/api/v1/admin/observability`, { headers: headersAdminB }),
    fetch(`${baseUrl}/api/v1/admin/orders/${order1.id}`, { headers: headersAdminB }),
    fetch(`${baseUrl}/api/v1/admin/stock/${stockItem.id}/movement`, {
      method: 'POST',
      headers: headersAdminB,
      body: JSON.stringify({ movementType: 'IN', quantity: 1 }),
    }),
  ]);

  assert.equal(ordersBRes.status, 200);
  assert.equal((await ordersBRes.json()).orders.length, 0);

  assert.equal(salesBRes.status, 200);
  assert.equal((await salesBRes.json()).summary.totalOrdersCount, 0);

  assert.equal(csvBRes.status, 200);
  assert.equal((await csvBRes.text()).includes(order1.order_code), false);

  assert.equal(obsBRes.status, 200);
  const obsBBody = await obsBRes.json();
  assert.equal(obsBBody.webhookAlerts.paymentWebhookFailures.length, 0);
  // Métricas HTTP do Tenant B não podem conter rotas exclusivas de pagamento/refund do Tenant A
  assert.equal(
    obsBBody.http.topRoutes.some((r) => r.route.includes('/refund')),
    false
  );

  assert.equal(crossOrderRes.status, 404);
  assert.equal(crossStockRes.status, 404);
});
