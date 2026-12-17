import assert from 'node:assert/strict';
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
const TEST_SECRET = 'pg-orders-lifecycle-secret-32-plus-chars!';

async function startTestServer(pool) {
  const app = createApp(pool, {
    config: {
      jwtSecret: TEST_SECRET,
      jwtTtlSeconds: 3600,
      isProduction: false,
      defaultTenantId: 1,
      defaultTenantSlug: 'docie-principal',
    },
    rateLimits: { enabled: false },
    disableLocalUploads: true,
  });

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

test('PostgreSQL integration: full order lifecycle, snapshots, idempotency, concurrency, cancel & tracking', {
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
  let userAId = null;
  let userBId = null;

  const { server, baseUrl } = await startTestServer(pool);

  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    const tenantIds = [tenantAId, tenantBId].filter(Boolean);
    const userIds = [userAId, userBId].filter(Boolean);

    if (tenantIds.length > 0) {
      await pool.query(`DELETE FROM order_status_history WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE tenant_id = ANY($1::int[]))`, [tenantIds]);
      await pool.query(`DELETE FROM orders WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM coupons WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM service_areas WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM price_suggestions WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM menu_item_ingredients WHERE menu_item_id IN (SELECT id FROM menu_items WHERE tenant_id = ANY($1::int[]))`, [tenantIds]);
      await pool.query(`DELETE FROM menu_option_items WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM menu_option_groups WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM menu_items WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM menu_categories WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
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

  const slugA = `orders-pg-a-${uniqueSuffix}`;
  const slugB = `orders-pg-b-${uniqueSuffix}`;
  const tRes = await pool.query(
    `INSERT INTO tenants (slug, name, active)
     VALUES ($1, 'Loja Pedidos A', TRUE), ($2, 'Loja Pedidos B', TRUE)
     RETURNING id`,
    [slugA, slugB]
  );
  tenantAId = tRes.rows[0].id;
  tenantBId = tRes.rows[1].id;

  const pwHash = hashPassword('SenhaForte123!');
  const uRes = await pool.query(
    `INSERT INTO users (name, email, password_hash, role)
     VALUES ($1, $2, $3, 'OPERATOR'), ($4, $5, $3, 'ADMIN')
     RETURNING id`,
    [
      'Operador A',
      `op-a-${uniqueSuffix}@docie.test`,
      pwHash,
      'Admin B',
      `adm-b-${uniqueSuffix}@docie.test`,
    ]
  );
  userAId = uRes.rows[0].id;
  userBId = uRes.rows[1].id;

  await pool.query(
    `INSERT INTO user_tenants (user_id, tenant_id, role, is_default)
     VALUES ($1, $2, 'OPERATOR', TRUE), ($3, $4, 'ADMIN', TRUE)`,
    [userAId, tenantAId, userBId, tenantBId]
  );

  const tokenA = signToken({ sub: userAId, name: 'Operador A', role: 'OPERATOR', tenantId: tenantAId }, 3600, TEST_SECRET);
  const tokenB = signToken({ sub: userBId, name: 'Admin B', role: 'ADMIN', tenantId: tenantBId }, 3600, TEST_SECRET);
  const headersA = { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` };
  const headersB = { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenB}` };

  // Setup stock, product with recipe + option groups, service area & coupon for Tenant A
  const stockRes = await pool.query(
    `INSERT INTO stock_items (name, unit, quantity, min_quantity, unit_cost, allow_negative_stock, active, tenant_id)
     VALUES ('Creme de Avelã PG', 'kg', 1.000, 0.200, 80.00, FALSE, TRUE, $1)
     RETURNING id`,
    [tenantAId]
  );
  const stockId = stockRes.rows[0].id;

  const menuRes = await pool.query(
    `INSERT INTO menu_items (name, category, description, sale_price, prepared_quantity, available, tenant_id)
     VALUES ('Torta de Avelã', 'Tortas', 'Massa folhada crocante', 60.00, 10, TRUE, $1)
     RETURNING id`,
    [tenantAId]
  );
  const menuId = menuRes.rows[0].id;

  await pool.query(
    `INSERT INTO menu_item_ingredients (menu_item_id, stock_item_id, quantity_required)
     VALUES ($1, $2, 0.200)`,
    [menuId, stockId]
  );

  const grpRes = await pool.query(
    `INSERT INTO menu_option_groups (tenant_id, menu_item_id, name, required, min_select, max_select)
     VALUES ($1, $2, 'Cobertura', TRUE, 1, 1) RETURNING id`,
    [tenantAId, menuId]
  );
  const optRes = await pool.query(
    `INSERT INTO menu_option_items (tenant_id, option_group_id, name, price_delta, available)
     VALUES ($1, $2, 'Ganache Extra', 10.00, TRUE) RETURNING id`,
    [tenantAId, grpRes.rows[0].id]
  );
  const optionId = optRes.rows[0].id;

  const areaRes = await pool.query(
    `INSERT INTO service_areas (neighborhood, city, delivery_fee, free_shipping_min_order, estimated_minutes, active, tenant_id)
     VALUES ('Jardins PG', 'São Paulo', 15.00, 200.00, 35, TRUE, $1) RETURNING id`,
    [tenantAId]
  );
  const areaId = areaRes.rows[0].id;

  const couponRes = await pool.query(
    `INSERT INTO coupons (code, description, discount_type, discount_value, min_order_value, max_uses, used_count, active, tenant_id)
     VALUES ('DOCIE10PG', '10% off', 'PERCENT', 10.00, 20.00, 5, 0, TRUE, $1) RETURNING id`,
    [tenantAId]
  );
  const couponId = couponRes.rows[0].id;

  // 1. Concurrent Idempotency-Key retries: 5 parallel POST /orders with forged price/total
  // Unit price = 60 + 10 = 70; qty 2 => subtotal = 140; fee = 15; discount 10% = 14; total = 141
  const idemKey = `idem-${uniqueSuffix}-1`;
  const deliveryPayload = {
    customerName: 'Mariana Cliente',
    customerPhone: '11988887777',
    fulfillmentType: 'DELIVERY',
    serviceAreaId: areaId,
    addressStreet: 'Alameda Santos',
    addressNumber: '500',
    paymentMethod: 'PIX',
    couponCode: 'DOCIE10PG',
    subtotal: 1,
    deliveryFee: 0,
    discountAmount: 99,
    total: 0.5,
    items: [
      {
        menuItemId: menuId,
        quantity: 2,
        selectedOptionIds: [optionId],
        notes: 'Escrever Parabéns',
        unitPrice: 0.01,
      },
    ],
  };

  const parallelResponses = await Promise.all(
    Array.from({ length: 5 }, () =>
      fetch(`${baseUrl}/api/v1/orders?storeSlug=${slugA}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': idemKey,
        },
        body: JSON.stringify(deliveryPayload),
      })
    )
  );
  const statuses = parallelResponses.map((r) => r.status);
  assert.equal(statuses.filter((s) => s === 201).length, 1);
  assert.equal(statuses.filter((s) => s === 200).length, 4);

  const bodies = await Promise.all(parallelResponses.map((r) => r.json()));
  const distinctCodes = new Set(bodies.map((b) => b.order.order_code));
  assert.equal(distinctCodes.size, 1);

  const createdDelivery = bodies.find((b) => !b.idempotentReplay).order;
  assert.equal(Number(createdDelivery.subtotal), 140);
  assert.equal(Number(createdDelivery.delivery_fee), 15);
  assert.equal(Number(createdDelivery.discount_amount), 14);
  assert.equal(Number(createdDelivery.total), 141);
  assert.equal(createdDelivery.payment_status, 'AGUARDANDO_PAGAMENTO');
  assert.equal(createdDelivery.items[0].notes, 'Escrever Parabéns');
  assert.equal(createdDelivery.items[0].options_snapshot_json.length, 1);
  assert.equal(createdDelivery.items[0].options_snapshot_json[0].optionName, 'Ganache Extra');

  // Verify stock & coupon were consumed ONLY ONCE (1.000 - 2*0.200 = 0.600)
  const stockCheck1 = await pool.query(`SELECT quantity FROM stock_items WHERE id = $1`, [stockId]);
  assert.equal(Number(stockCheck1.rows[0].quantity), 0.6);
  const couponCheck1 = await pool.query(`SELECT used_count FROM coupons WHERE id = $1`, [couponId]);
  assert.equal(couponCheck1.rows[0].used_count, 1);

  // Same Idempotency-Key with altered payload returns 409 IDEMPOTENCY_KEY_CONFLICT
  const conflictIdemRes = await fetch(`${baseUrl}/api/v1/orders?storeSlug=${slugA}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': idemKey,
    },
    body: JSON.stringify({
      ...deliveryPayload,
      items: [{ menuItemId: menuId, quantity: 1, selectedOptionIds: [optionId] }],
    }),
  });
  assert.equal(conflictIdemRes.status, 409);
  assert.equal((await conflictIdemRes.json()).code, 'IDEMPOTENCY_KEY_CONFLICT');

  // Duplicate payload WITHOUT Idempotency-Key is rejected within 60s (409 DUPLICATE_ORDER)
  const noKeyOrder1 = await fetch(`${baseUrl}/api/v1/orders?storeSlug=${slugA}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      customerName: 'Carlos Sem Chave',
      customerPhone: '11977776666',
      fulfillmentType: 'PICKUP',
      paymentMethod: 'CARTAO',
      items: [{ menuItemId: menuId, quantity: 1, selectedOptionIds: [optionId] }],
    }),
  });
  assert.equal(noKeyOrder1.status, 201);
  const pickupOrder = (await noKeyOrder1.json()).order;
  assert.equal(pickupOrder.fulfillment_type, 'PICKUP');
  assert.equal(Number(pickupOrder.delivery_fee), 0);

  const dupNoKeyRes = await fetch(`${baseUrl}/api/v1/orders?storeSlug=${slugA}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      customerName: 'Carlos Sem Chave',
      customerPhone: '11977776666',
      fulfillmentType: 'PICKUP',
      paymentMethod: 'CARTAO',
      items: [{ menuItemId: menuId, quantity: 1, selectedOptionIds: [optionId] }],
    }),
  });
  assert.equal(dupNoKeyRes.status, 409);
  const dupNoKeyBody = await dupNoKeyRes.json();
  assert.equal(dupNoKeyBody.code, 'DUPLICATE_ORDER');
  assert.equal(dupNoKeyBody.error.includes(pickupOrder.order_code), false);

  // Mutate catalog price to verify existing order snapshots are immutable
  await pool.query(`UPDATE menu_items SET sale_price = 999.00 WHERE id = $1`, [menuId]);
  await pool.query(`UPDATE menu_option_items SET price_delta = 50.00 WHERE id = $1`, [optionId]);

  const trackAfterCatalogEdit = await fetch(
    `${baseUrl}/api/v1/orders/track/${createdDelivery.order_code}?storeSlug=${slugA}`
  );
  assert.equal(trackAfterCatalogEdit.status, 200);
  const trackedDelivery = (await trackAfterCatalogEdit.json()).order;
  assert.equal(Number(trackedDelivery.items[0].unit_price_snapshot), 70);
  assert.equal(trackedDelivery.customer_name, undefined);
  assert.equal(trackedDelivery.customer_phone, undefined);
  assert.equal(trackedDelivery.address_street, undefined);
  assert.equal(trackedDelivery.cancellation_reason, undefined);
  assert.equal(trackedDelivery.items[0].notes, undefined);
  assert.ok(trackedDelivery.statusHistory.length >= 1);
  assert.match(createdDelivery.order_code, /^DOC-[A-F0-9]{8}$/);

  // 2. Race on last remaining stock (0.400 left -> 2 units max) between 2 different customers
  const [race1, race2] = await Promise.all([
    fetch(`${baseUrl}/api/v1/orders?storeSlug=${slugA}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customerName: 'Comprador Corrida 1',
        customerPhone: '11911112222',
        fulfillmentType: 'PICKUP',
        paymentMethod: 'DINHEIRO',
        items: [{ menuItemId: menuId, quantity: 2, selectedOptionIds: [optionId] }],
      }),
    }),
    fetch(`${baseUrl}/api/v1/orders?storeSlug=${slugA}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customerName: 'Comprador Corrida 2',
        customerPhone: '11933334444',
        fulfillmentType: 'PICKUP',
        paymentMethod: 'DINHEIRO',
        items: [{ menuItemId: menuId, quantity: 2, selectedOptionIds: [optionId] }],
      }),
    }),
  ]);
  const raceStatuses = [race1.status, race2.status].sort((a, b) => a - b);
  assert.deepEqual(raceStatuses, [201, 409]);

  const stockCheckZero = await pool.query(`SELECT quantity FROM stock_items WHERE id = $1`, [stockId]);
  assert.equal(Number(stockCheckZero.rows[0].quantity), 0);

  // 3. State machine enforcement & PICKUP workflow (PENDENTE -> CONFIRMADO -> EM_PREPARO -> ENTREGUE)
  // Invalid direct jump PENDENTE -> ENTREGUE must return 409
  const badJump = await fetch(`${baseUrl}/api/v1/admin/orders/${pickupOrder.id}/status`, {
    method: 'PATCH',
    headers: headersA,
    body: JSON.stringify({ status: 'ENTREGUE' }),
  });
  assert.equal(badJump.status, 409);
  assert.equal((await badJump.json()).code, 'INVALID_STATUS_TRANSITION');

  assert.equal(
    (
      await fetch(`${baseUrl}/api/v1/admin/orders/${pickupOrder.id}/status`, {
        method: 'PATCH',
        headers: headersA,
        body: JSON.stringify({ status: 'CONFIRMADO' }),
      })
    ).status,
    200
  );
  assert.equal(
    (
      await fetch(`${baseUrl}/api/v1/admin/orders/${pickupOrder.id}/status`, {
        method: 'PATCH',
        headers: headersA,
        body: JSON.stringify({ status: 'EM_PREPARO' }),
      })
    ).status,
    200
  );

  // PICKUP cannot move to SAIU_ENTREGA
  const pickupOutRes = await fetch(`${baseUrl}/api/v1/admin/orders/${pickupOrder.id}/status`, {
    method: 'PATCH',
    headers: headersA,
    body: JSON.stringify({ status: 'SAIU_ENTREGA' }),
  });
  assert.equal(pickupOutRes.status, 409);

  // PICKUP moves directly from EM_PREPARO -> ENTREGUE
  assert.equal(
    (
      await fetch(`${baseUrl}/api/v1/admin/orders/${pickupOrder.id}/status`, {
        method: 'PATCH',
        headers: headersA,
        body: JSON.stringify({ status: 'ENTREGUE' }),
      })
    ).status,
    200
  );

  // Delivered terminal order cannot be cancelled
  const cancelDeliveredRes = await fetch(`${baseUrl}/api/v1/admin/orders/${pickupOrder.id}/cancel`, {
    method: 'POST',
    headers: headersA,
    body: JSON.stringify({ reason: 'Tarde demais' }),
  });
  assert.equal(cancelDeliveredRes.status, 409);

  // 4. Tenant isolation on order detail/history/cancel
  const crossGet = await fetch(`${baseUrl}/api/v1/admin/orders/${createdDelivery.id}`, {
    headers: headersB,
  });
  assert.equal(crossGet.status, 404);
  const crossCancel = await fetch(`${baseUrl}/api/v1/admin/orders/${createdDelivery.id}/cancel`, {
    method: 'POST',
    headers: headersB,
    body: JSON.stringify({ reason: 'Invasão' }),
  });
  assert.equal(crossCancel.status, 404);

  // 5. Concurrent double cancel restores 0.400 stock + coupon used_count ONCE, hides reason publicly & records history
  const [cancelResA, cancelResB] = await Promise.all([
    fetch(`${baseUrl}/api/v1/admin/orders/${createdDelivery.id}/cancel`, {
      method: 'POST',
      headers: headersA,
      body: JSON.stringify({ reason: 'Cliente desistiu' }),
    }),
    fetch(`${baseUrl}/api/v1/admin/orders/${createdDelivery.id}/cancel`, {
      method: 'POST',
      headers: headersA,
      body: JSON.stringify({ reason: 'Cliente desistiu retry' }),
    }),
  ]);
  assert.equal(cancelResA.status, 200);
  assert.equal(cancelResB.status, 200);
  const [cancelBodyA, cancelBodyB] = await Promise.all([cancelResA.json(), cancelResB.json()]);
  assert.deepEqual([cancelBodyA.alreadyCancelled, cancelBodyB.alreadyCancelled].sort(), [false, true]);
  assert.equal(cancelBodyA.order.status, 'CANCELADO');
  assert.equal(cancelBodyA.order.payment_status, 'CANCELADO');

  const stockAfterCancel = await pool.query(`SELECT quantity FROM stock_items WHERE id = $1`, [stockId]);
  assert.equal(Number(stockAfterCancel.rows[0].quantity), 0.4);
  const couponAfterCancel = await pool.query(`SELECT used_count FROM coupons WHERE id = $1`, [couponId]);
  assert.equal(couponAfterCancel.rows[0].used_count, 0);

  // Public tracking after cancel still omits cancellation_reason and item notes (LGPD)
  const trackCancelledRes = await fetch(
    `${baseUrl}/api/v1/orders/track/${createdDelivery.order_code}?storeSlug=${slugA}`
  );
  assert.equal(trackCancelledRes.status, 200);
  const trackedCancelled = (await trackCancelledRes.json()).order;
  assert.equal(trackedCancelled.status, 'CANCELADO');
  assert.equal(trackedCancelled.cancellation_reason, undefined);
  assert.equal(trackedCancelled.items[0].notes, undefined);

  // Admin orders endpoint rejects invalid filters cleanly with 400
  const badStatusQuery = await fetch(`${baseUrl}/api/v1/admin/orders?status=INVALIDO`, { headers: headersA });
  assert.equal(badStatusQuery.status, 400);
  const badFtQuery = await fetch(`${baseUrl}/api/v1/admin/orders?fulfillmentType=DRONE`, { headers: headersA });
  assert.equal(badFtQuery.status, 400);

  // History endpoint returns audit trail
  const histRes = await fetch(`${baseUrl}/api/v1/admin/orders/${createdDelivery.id}/history`, {
    headers: headersA,
  });
  assert.equal(histRes.status, 200);
  const histBody = await histRes.json();
  assert.equal(histBody.history.length, 2);
  assert.equal(histBody.history[0].to_status, 'PENDENTE');
  assert.equal(histBody.history[1].from_status, 'PENDENTE');
  assert.equal(histBody.history[1].to_status, 'CANCELADO');
});
