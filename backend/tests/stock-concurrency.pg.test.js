import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';

import { createApp } from '../src/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { createPool } from '../src/db/pool.js';
import { hashPassword, signToken } from '../src/services/authService.js';
import { createOrder } from '../src/services/orderService.js';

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
const TEST_SECRET = 'pg-concurrency-test-secret-with-32-plus-chars!';

async function startTestServer(pool) {
  const app = createApp(pool, {
    config: {
      jwtSecret: TEST_SECRET,
      jwtTtlSeconds: 3600,
      isProduction: false,
      defaultTenantId: 1,
      defaultTenantSlug: 'docie-principal',
    },
    disableLocalUploads: true,
  });

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

test('PostgreSQL integration: stock concurrency, negative guard, history preservation, catalog & multi-tenant', {
  skip: !PG_URL ? 'TEST_DATABASE_URL (ou DATABASE_URL local) não definido.' : false,
}, async (t) => {
  const pool = createPool(PG_URL);
  const { rows: tblCheck } = await pool.query(
    `SELECT EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'stock_items' AND column_name = 'package_weight'
     ) AS ok`
  );
  if (!tblCheck[0]?.ok) {
    await runMigrations(pool);
  }

  const uniqueSuffix = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
  let tenantAId = null;
  let tenantBId = null;
  let userAId = null;
  let userBId = null;

  const { server, baseUrl } = await startTestServer(pool);

  t.after(async () => {
    server.close();
    const tenantIds = [tenantAId, tenantBId].filter(Boolean);
    const userIds = [userAId, userBId].filter(Boolean);

    if (tenantIds.length > 0) {
      await pool.query(`DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE tenant_id = ANY($1::int[]))`, [tenantIds]);
      await pool.query(`DELETE FROM orders WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM service_areas WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM price_suggestions WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM menu_item_ingredients WHERE menu_item_id IN (SELECT id FROM menu_items WHERE tenant_id = ANY($1::int[]))`, [tenantIds]);
      await pool.query(`DELETE FROM menu_option_items WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM menu_option_groups WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM menu_items WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM menu_categories WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM stock_movements WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM stock_price_quotes WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM stock_items WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM user_tenants WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM tenants WHERE id = ANY($1::int[])`, [tenantIds]);
    }
    if (userIds.length > 0) {
      await pool.query(`DELETE FROM users WHERE id = ANY($1::int[])`, [userIds]);
    }
    await pool.end();
  });

  // Setup 2 isolated test tenants & users
  const tRes = await pool.query(
    `INSERT INTO tenants (slug, name, active)
     VALUES ($1, 'Confeitaria PG A', TRUE), ($2, 'Confeitaria PG B', TRUE)
     RETURNING id`,
    [`pg-test-a-${uniqueSuffix}`, `pg-test-b-${uniqueSuffix}`]
  );
  tenantAId = tRes.rows[0].id;
  tenantBId = tRes.rows[1].id;

  const pw = hashPassword('SenhaPG123!');
  const uRes = await pool.query(
    `INSERT INTO users (name, email, password_hash, role)
     VALUES ($1, $2, $3, 'OWNER'), ($4, $5, $3, 'OWNER')
     RETURNING id, name, email`,
    [
      'Gestor PG A',
      `pg-a-${uniqueSuffix}@docie.com.br`,
      pw,
      'Gestor PG B',
      `pg-b-${uniqueSuffix}@docie.com.br`,
    ]
  );
  userAId = uRes.rows[0].id;
  userBId = uRes.rows[1].id;

  await pool.query(
    `INSERT INTO user_tenants (user_id, tenant_id, role, is_default, active)
     VALUES ($1, $2, 'OWNER', TRUE, TRUE), ($3, $4, 'OWNER', TRUE, TRUE)`,
    [userAId, tenantAId, userBId, tenantBId]
  );

  const tokenA = signToken(
    { sub: userAId, email: uRes.rows[0].email, name: uRes.rows[0].name, role: 'OWNER', tenantId: tenantAId },
    3600,
    TEST_SECRET
  );
  const tokenB = signToken(
    { sub: userBId, email: uRes.rows[1].email, name: uRes.rows[1].name, role: 'OWNER', tenantId: tenantBId },
    3600,
    TEST_SECRET
  );

  const authHeadersA = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${tokenA}`,
  };
  const authHeadersB = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${tokenB}`,
  };

  // 1. Create stock item with initial balance 10.000 kg (logs INITIAL movement with actor)
  const createStockRes = await fetch(`${baseUrl}/api/v1/admin/stock`, {
    method: 'POST',
    headers: authHeadersA,
    body: JSON.stringify({
      name: 'Chocolate Callebaut 54%',
      sku: `CAL-54-${uniqueSuffix}`,
      category: 'Chocolates',
      unit: 'kg',
      quantity: 10,
      minQuantity: 2,
      unitCost: 85.5,
      allowNegativeStock: false,
    }),
  });
  assert.equal(createStockRes.status, 201);
  const createdStock = (await createStockRes.json()).item;
  assert.equal(Number(createdStock.quantity), 10);

  // 2. Concurrent deductions: 5 requests x 3 kg = 15 kg requested vs 10 kg available
  const raceResponses = await Promise.all(
    Array.from({ length: 5 }, (_, idx) =>
      fetch(`${baseUrl}/api/v1/admin/stock/${createdStock.id}/movement`, {
        method: 'POST',
        headers: authHeadersA,
        body: JSON.stringify({
          movementType: 'OUT',
          quantity: 3,
          reason: `Lote concorrente ${idx + 1}`,
        }),
      })
    )
  );

  const okResponses = raceResponses.filter((r) => r.status === 200);
  const conflictResponses = raceResponses.filter((r) => r.status === 409);
  assert.equal(okResponses.length, 3);
  assert.equal(conflictResponses.length, 2);

  for (const conflictRes of conflictResponses) {
    const body = await conflictRes.json();
    assert.equal(body.code, 'INSUFFICIENT_STOCK');
  }

  // Verify final exact balance = 1.000 kg (triggered low stock alert too since minQuantity = 2)
  const stockListA = await (await fetch(`${baseUrl}/api/v1/admin/stock`, { headers: authHeadersA })).json();
  const reloadedStock = stockListA.items.find((i) => i.id === createdStock.id);
  assert.equal(Number(reloadedStock.quantity), 1);

  const alertsRes = await (await fetch(`${baseUrl}/api/v1/admin/stock/alerts`, { headers: authHeadersA })).json();
  assert.equal(alertsRes.count, 1);
  assert.equal(alertsRes.alerts[0].id, createdStock.id);
  assert.equal(alertsRes.alerts[0].deficit, 1);

  // 3. LOSS & ADJUSTMENT require reason and record full audit trail (origin, actor, balance_before -> after)
  const missingReasonLoss = await fetch(`${baseUrl}/api/v1/admin/stock/${createdStock.id}/movement`, {
    method: 'POST',
    headers: authHeadersA,
    body: JSON.stringify({ movementType: 'LOSS', quantity: 0.25 }),
  });
  assert.equal(missingReasonLoss.status, 400);

  const validLoss = await fetch(`${baseUrl}/api/v1/admin/stock/${createdStock.id}/movement`, {
    method: 'POST',
    headers: authHeadersA,
    body: JSON.stringify({
      movementType: 'LOSS',
      quantity: 0.25,
      reason: 'Derretimento no transporte',
    }),
  });
  assert.equal(validLoss.status, 200);
  const lossPayload = await validLoss.json();
  assert.equal(Number(lossPayload.item.quantity), 0.75);
  assert.equal(lossPayload.movement.origin, 'LOSS');
  assert.equal(lossPayload.movement.actor_user_id, userAId);
  assert.equal(lossPayload.movement.actor_name, 'Gestor PG A');
  assert.equal(Number(lossPayload.movement.balance_before), 1);
  assert.equal(Number(lossPayload.movement.balance_after), 0.75);

  // Verify Tenant B cannot see Tenant A's alerts or movements
  const alertsB = await (await fetch(`${baseUrl}/api/v1/admin/stock/alerts`, { headers: authHeadersB })).json();
  assert.equal(alertsB.count, 0);
  const movsB = await (await fetch(`${baseUrl}/api/v1/admin/stock/${createdStock.id}/movements`, { headers: authHeadersB })).json();
  assert.equal(movsB.movements.length, 0);

  // 4. Category CRUD + Menu product with recipe + Option Groups + Cost/Margin suggestions
  const catRes = await fetch(`${baseUrl}/api/v1/admin/categories`, {
    method: 'POST',
    headers: authHeadersA,
    body: JSON.stringify({ name: 'Trufas Especiais', sortOrder: 1 }),
  });
  assert.equal(catRes.status, 201);
  const createdCat = (await catRes.json()).category;

  const menuRes = await fetch(`${baseUrl}/api/v1/admin/menu`, {
    method: 'POST',
    headers: authHeadersA,
    body: JSON.stringify({
      name: 'Caixa Trufa Belga',
      category: 'Trufas Especiais',
      salePrice: 40,
      targetMarginPct: 60,
      ingredients: [{ stockItemId: createdStock.id, quantityRequired: 0.2 }], // 0.2 * 85.50 = 17.10
      optionGroups: [
        {
          name: 'Embalagem presente',
          required: false,
          minSelect: 0,
          maxSelect: 1,
          items: [{ name: 'Caixa com fita de cetim', priceDelta: 6.5 }],
        },
      ],
    }),
  });
  assert.equal(menuRes.status, 201);
  const createdMenu = (await menuRes.json()).item;
  assert.equal(createdMenu.category_id, createdCat.id);
  assert.equal(createdMenu.calculatedCost, 17.1);
  assert.equal(createdMenu.optionGroups.length, 1);

  // Price update on stock item generates suggestion based on decimal cost
  const updateCostRes = await fetch(`${baseUrl}/api/v1/admin/stock/${createdStock.id}`, {
    method: 'PUT',
    headers: authHeadersA,
    body: JSON.stringify({ unitCost: 100 }),
  });
  assert.equal(updateCostRes.status, 200);
  const costResult = await updateCostRes.json();
  assert.equal(costResult.suggestions.length, 1);
  // New cost = 0.2 * 100 = 20.00; suggested price for 60% = 50.00
  assert.equal(Number(costResult.suggestions[0].new_cost), 20);
  assert.equal(Number(costResult.suggestions[0].suggested_sale_price), 50);

  // Unlinking recipe before testing Rule 6 (cannot erase stock movement history)
  // First verify invalid ID fails with 400 and does NOT leak tenant movements
  const badIdMovRes = await fetch(`${baseUrl}/api/v1/admin/stock/abc/movements`, {
    headers: authHeadersA,
  });
  assert.equal(badIdMovRes.status, 400);

  // Verify case-insensitive category duplicate is blocked with 409
  const dupCatRes = await fetch(`${baseUrl}/api/v1/admin/categories`, {
    method: 'POST',
    headers: authHeadersA,
    body: JSON.stringify({ name: 'trufas especiais' }),
  });
  assert.equal(dupCatRes.status, 409);

  // Verify direct store order deduction blocks negative stock when allow_negative_stock = FALSE
  const areaRes = await pool.query(
    `INSERT INTO service_areas (neighborhood, city, delivery_fee, estimated_minutes, active, tenant_id)
     VALUES ('Centro Teste PG', 'São Paulo', 5, 30, TRUE, $1) RETURNING id`,
    [tenantAId]
  );
  await assert.rejects(
    () =>
      createOrder(
        pool,
        {
          customerName: 'Cliente Sem Estoque',
          customerPhone: '11999999999',
          serviceAreaId: areaRes.rows[0].id,
          addressStreet: 'Rua Teste',
          addressNumber: '10',
          paymentMethod: 'DINHEIRO',
          items: [{ menuItemId: createdMenu.id, quantity: 5 }], // requires 1.0 kg vs 0.75 kg left
        },
        tenantAId
      ),
    (err) => err.status === 409 && err.code === 'INSUFFICIENT_STOCK'
  );

  // Unlinking recipe before testing Rule 6 (cannot erase stock movement history)
  const unlinkRes = await fetch(`${baseUrl}/api/v1/admin/menu/${createdMenu.id}`, {
    method: 'PUT',
    headers: authHeadersA,
    body: JSON.stringify({ ingredients: [] }),
  });
  assert.equal(unlinkRes.status, 200);

  // Direct DELETE on stock_items is blocked at DB FK level (23503) when movements exist
  await assert.rejects(
    () => pool.query(`DELETE FROM stock_items WHERE id = $1`, [createdStock.id]),
    (err) => err.code === '23503'
  );

  // HTTP DELETE archives the stock item while keeping 100% of stock_movements intact
  const delStockRes = await fetch(`${baseUrl}/api/v1/admin/stock/${createdStock.id}`, {
    method: 'DELETE',
    headers: authHeadersA,
  });
  assert.equal(delStockRes.status, 200);
  const delPayload = await delStockRes.json();
  assert.equal(delPayload.deleted, true);
  assert.equal(delPayload.archived, true);

  // Archived stock item cannot be edited nor linked to new menu recipes
  const editArchivedRes = await fetch(`${baseUrl}/api/v1/admin/stock/${createdStock.id}`, {
    method: 'PUT',
    headers: authHeadersA,
    body: JSON.stringify({ name: 'Tentativa Editar Arquivado' }),
  });
  assert.equal(editArchivedRes.status, 409);

  const linkArchivedMenuRes = await fetch(`${baseUrl}/api/v1/admin/menu`, {
    method: 'POST',
    headers: authHeadersA,
    body: JSON.stringify({
      name: 'Produto Com Arquivado',
      category: 'Trufas Especiais',
      salePrice: 30,
      ingredients: [{ stockItemId: createdStock.id, quantityRequired: 0.1 }],
    }),
  });
  assert.equal(linkArchivedMenuRes.status, 400);

  // Same SKU can be reused for a new active stock item after archiving the old one
  // Includes explicit packageWeight / packageWeightUnit persistence & update clearing
  const reuseSkuRes = await fetch(`${baseUrl}/api/v1/admin/stock`, {
    method: 'POST',
    headers: authHeadersA,
    body: JSON.stringify({
      name: 'Chocolate Callebaut Novo Lote',
      sku: `CAL-54-${uniqueSuffix}`,
      unit: 'un',
      packageWeight: 2.5,
      packageWeightUnit: 'kg',
      quantity: 5,
      unitCost: 90,
    }),
  });
  assert.equal(reuseSkuRes.status, 201);
  const reusedStock = (await reuseSkuRes.json()).item;
  assert.equal(Number(reusedStock.package_weight), 2.5);
  assert.equal(reusedStock.package_weight_unit, 'kg');

  const updateWeightRes = await fetch(`${baseUrl}/api/v1/admin/stock/${reusedStock.id}`, {
    method: 'PUT',
    headers: authHeadersA,
    body: JSON.stringify({
      packageWeight: 400,
      packageWeightUnit: 'g',
    }),
  });
  assert.equal(updateWeightRes.status, 200);
  const updatedWeightItem = (await updateWeightRes.json()).item;
  assert.equal(Number(updatedWeightItem.package_weight), 400);
  assert.equal(updatedWeightItem.package_weight_unit, 'g');

  const movHistoryA = await (
    await fetch(`${baseUrl}/api/v1/admin/stock/${createdStock.id}/movements`, { headers: authHeadersA })
  ).json();
  // INITIAL (10) + 3 OUT (-3 each) + 1 LOSS (-0.25) = 5 historical records preserved
  assert.equal(movHistoryA.movements.length, 5);
});
