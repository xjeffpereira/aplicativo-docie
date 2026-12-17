import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';

import { createApp } from '../src/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { createPool } from '../src/db/pool.js';
import { hashPassword, signToken } from '../src/services/authService.js';
import {
  clearMemoryIntegrationCache,
  resetCircuitBreakers,
} from '../src/services/integrations/integrationCore.js';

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

const TEST_SECRET = 'pg-ext-integrations-secret-32-plus-chars!';
const FAKE_RESEND_KEY = 're_pg_secret_key_do_not_log';
const FAKE_CLOUD_SECRET = 'cloud_pg_secret_do_not_log';
const TINY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

test('PostgreSQL integration: ViaCEP/IBGE cache, Resend order notifications, Cloudinary fallback, RBAC & LGPD', {
  skip: !PG_URL ? 'TEST_DATABASE_URL (ou DATABASE_URL local) não definido.' : false,
}, async (t) => {
  clearMemoryIntegrationCache();
  resetCircuitBreakers();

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

  const mockState = {
    viacepCalls: 0,
    ibgeCalls: 0,
    resendEmails: [],
    cloudinaryShouldFail: false,
  };

  const mockFetcher = async (url, init = {}) => {
    const parsed = new URL(url);
    if (parsed.hostname === 'viacep.com.br') {
      mockState.viacepCalls += 1;
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify({
            cep: '05435-030',
            logradouro: 'Rua Purpurina PG',
            complemento: '',
            bairro: `Vila Madalena ${uniqueSuffix}`,
            localidade: 'São Paulo',
            uf: 'SP',
            ibge: '3550308',
          });
        },
      };
    }

    if (parsed.hostname === 'servicodados.ibge.gov.br') {
      mockState.ibgeCalls += 1;
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify([
            { id: 3509502, nome: 'Campinas' },
            { id: 3550308, nome: 'São Paulo' },
          ]);
        },
      };
    }

    if (parsed.hostname === 'api.resend.com' && parsed.pathname === '/emails') {
      const body = init.body ? JSON.parse(init.body) : {};
      mockState.resendEmails.push({
        to: body.to,
        subject: body.subject,
        idempotencyKey: init.headers?.['Idempotency-Key'] || null,
      });
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify({ id: `resend_pg_${mockState.resendEmails.length}` });
        },
      };
    }

    if (parsed.hostname === 'api.cloudinary.com') {
      if (mockState.cloudinaryShouldFail) {
        return { ok: false, status: 502, async text() { return 'Upstream error'; } };
      }
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify({
            secure_url: `https://res.cloudinary.com/docie-pg/image/upload/v1/docie-menu/${uniqueSuffix}.png`,
            format: 'png',
          });
        },
      };
    }

    throw new Error(`Unexpected external fetch in PG test: ${url}`);
  };

  const app = createApp(pool, {
    config: {
      jwtSecret: TEST_SECRET,
      jwtTtlSeconds: 3600,
      isProduction: false,
      defaultTenantId: 1,
      defaultTenantSlug: 'docie-principal',
      postalCodeProvider: 'VIACEP',
      locationProvider: 'IBGE',
      emailProvider: 'RESEND',
      resendApiKey: FAKE_RESEND_KEY,
      emailFrom: 'Dociê <pedidos@docie.com.br>',
      resendDailyQuotaLimit: 100,
      resendMonthlyQuotaLimit: 3000,
      imageStorageProvider: 'CLOUDINARY',
      imageStorageFallbackLocal: true,
      cloudinaryCloudName: 'docie-pg',
      cloudinaryApiKey: 'cloud_key_pg',
      cloudinaryApiSecret: FAKE_CLOUD_SECRET,
      cloudinaryFolder: 'docie-menu',
      appPublicUrl: 'http://localhost:5173',
      externalHttpTimeoutMs: 4000,
      externalHttpMaxRetries: 0,
    },
    rateLimits: { enabled: false },
    disableLocalUploads: true,
    awaitNotifications: true,
    fetcher: mockFetcher,
  });

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  t.after(async () => {
    clearMemoryIntegrationCache();
    resetCircuitBreakers();
    await new Promise((resolve) => server.close(resolve));

    const tenantIds = [tenantAId, tenantBId].filter(Boolean);
    const userIds = [userAdminA, userOpA, userAdminB].filter(Boolean);

    await pool.query(
      `DELETE FROM integration_cache WHERE cache_key IN ('viacep:05435030', 'ibge:municipios:SP')`
    );

    if (tenantIds.length > 0) {
      await pool.query(`DELETE FROM external_integration_logs WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM uploaded_images WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM order_status_history WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(
        `DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE tenant_id = ANY($1::int[]))`,
        [tenantIds]
      );
      await pool.query(`DELETE FROM orders WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM service_areas WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(
        `DELETE FROM menu_item_ingredients WHERE menu_item_id IN (SELECT id FROM menu_items WHERE tenant_id = ANY($1::int[]))`,
        [tenantIds]
      );
      await pool.query(`DELETE FROM menu_items WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
      await pool.query(`DELETE FROM menu_categories WHERE tenant_id = ANY($1::int[])`, [tenantIds]);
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

  // Setup 2 isolated tenants
  const slugA = `ext-a-${uniqueSuffix}`;
  const slugB = `ext-b-${uniqueSuffix}`;
  const tRes = await pool.query(
    `INSERT INTO tenants (slug, name, active)
     VALUES ($1, 'Dociê Ext A', TRUE), ($2, 'Dociê Ext B', TRUE)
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
      'Admin Ext A',
      `adm-ext-a-${uniqueSuffix}@docie.test`,
      pwHash,
      'Op Ext A',
      `op-ext-a-${uniqueSuffix}@docie.test`,
      'Admin Ext B',
      `adm-ext-b-${uniqueSuffix}@docie.test`,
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

  const headersAdminA = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${signToken({ sub: userAdminA, name: 'Admin Ext A', role: 'ADMIN', tenantId: tenantAId }, 3600, TEST_SECRET)}`,
  };
  const headersOpA = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${signToken({ sub: userOpA, name: 'Op Ext A', role: 'OPERATOR', tenantId: tenantAId }, 3600, TEST_SECRET)}`,
  };
  const headersAdminB = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${signToken({ sub: userAdminB, name: 'Admin Ext B', role: 'ADMIN', tenantId: tenantBId }, 3600, TEST_SECRET)}`,
  };

  // Seed service area & menu item for Tenant A
  const areaRes = await pool.query(
    `INSERT INTO service_areas (neighborhood, city, delivery_fee, estimated_minutes, active, tenant_id)
     VALUES ($1, 'São Paulo', 9.00, 35, TRUE, $2)
     RETURNING id`,
    [`Vila Madalena ${uniqueSuffix}`, tenantAId]
  );
  const areaId = areaRes.rows[0].id;

  const menuRes = await pool.query(
    `INSERT INTO menu_items (name, category, sale_price, prepared_quantity, available, tenant_id)
     VALUES ('Bolo Red Velvet Ext', 'Bolos', 80.00, 5, TRUE, $1)
     RETURNING id`,
    [tenantAId]
  );
  const menuId = menuRes.rows[0].id;

  // Clean pre-existing cache entries so fetch count is deterministic
  await pool.query(
    `DELETE FROM integration_cache WHERE cache_key IN ('viacep:05435030', 'ibge:municipios:SP')`
  );

  // 1. ViaCEP lookup + PostgreSQL cache persistence across clearMemoryIntegrationCache()
  const cepRes1 = await fetch(`${baseUrl}/api/v1/lookup/cep/05435-030?storeSlug=${slugA}`);
  assert.equal(cepRes1.status, 200);
  const cepBody1 = await cepRes1.json();
  assert.equal(cepBody1.found, true);
  assert.equal(cepBody1.matchedServiceAreaId, areaId);
  assert.equal(mockState.viacepCalls, 1);

  clearMemoryIntegrationCache();
  const cepRes2 = await fetch(`${baseUrl}/api/v1/lookup/cep/05435030?storeSlug=${slugA}`);
  assert.equal(cepRes2.status, 200);
  const cepBody2 = await cepRes2.json();
  assert.equal(cepBody2.cached, true);
  assert.equal(cepBody2.matchedServiceAreaId, areaId);
  assert.equal(mockState.viacepCalls, 1);

  // 2. IBGE states + cached municipalities
  const statesRes = await fetch(`${baseUrl}/api/v1/locations/states`);
  assert.equal(statesRes.status, 200);
  assert.equal((await statesRes.json()).states.length, 27);

  const munRes1 = await fetch(`${baseUrl}/api/v1/locations/states/SP/municipalities?storeSlug=${slugA}`);
  assert.equal(munRes1.status, 200);
  assert.equal((await munRes1.json()).municipalities.length, 2);
  assert.equal(mockState.ibgeCalls, 1);

  // 3. Order with customerEmail + addressZip triggers ORDER_CREATED email and keeps LGPD projection clean
  const rawCustomerEmail = `DocieCliente.${uniqueSuffix}@Teste.com.br`;
  const orderRes = await fetch(`${baseUrl}/api/v1/orders?storeSlug=${slugA}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      customerName: 'Cliente Notificação',
      customerPhone: '11988887777',
      customerEmail: rawCustomerEmail,
      fulfillmentType: 'DELIVERY',
      serviceAreaId: areaId,
      addressZip: '05435-030',
      addressStreet: 'Rua Purpurina PG',
      addressNumber: '100',
      paymentMethod: 'PIX',
      items: [{ menuItemId: menuId, quantity: 1 }],
    }),
  });
  assert.equal(orderRes.status, 201);
  const order = (await orderRes.json()).order;
  assert.equal(order.customer_email, rawCustomerEmail.toLowerCase());
  assert.equal(order.address_zip, '05435030');
  assert.equal(mockState.resendEmails.length, 1);
  assert.deepEqual(mockState.resendEmails[0].to, [rawCustomerEmail.toLowerCase()]);
  assert.ok(mockState.resendEmails[0].idempotencyKey);

  // Public tracking MUST NOT expose customer_email or address_zip
  const trackRes = await fetch(`${baseUrl}/api/v1/orders/track/${order.order_code}?storeSlug=${slugA}`);
  assert.equal(trackRes.status, 200);
  const trackedOrder = (await trackRes.json()).order;
  assert.equal(trackedOrder.customer_email, undefined);
  assert.equal(trackedOrder.address_zip, undefined);

  // Status advance -> CONFIRMADO triggers ORDER_STATUS_UPDATED email
  const statusRes = await fetch(`${baseUrl}/api/v1/admin/orders/${order.id}/status`, {
    method: 'PATCH',
    headers: headersOpA,
    body: JSON.stringify({ status: 'CONFIRMADO' }),
  });
  assert.equal(statusRes.status, 200);
  assert.equal(mockState.resendEmails.length, 2);

  // 4. Cloudinary signed upload & automatic fallback to LOCAL_PG on upstream failure
  const cloudRes = await fetch(`${baseUrl}/api/v1/admin/uploads/image`, {
    method: 'POST',
    headers: headersAdminA,
    body: JSON.stringify({ dataUrl: TINY_PNG }),
  });
  assert.equal(cloudRes.status, 201);
  const cloudBody = await cloudRes.json();
  assert.equal(cloudBody.provider, 'CLOUDINARY');
  assert.equal(cloudBody.fallbackUsed, false);

  mockState.cloudinaryShouldFail = true;
  const fallbackRes = await fetch(`${baseUrl}/api/v1/admin/uploads/image`, {
    method: 'POST',
    headers: headersAdminA,
    body: JSON.stringify({ dataUrl: TINY_PNG }),
  });
  assert.equal(fallbackRes.status, 201);
  const fallbackBody = await fallbackRes.json();
  assert.equal(fallbackBody.provider, 'LOCAL_PG');
  assert.equal(fallbackBody.fallbackUsed, true);
  assert.match(fallbackBody.url, /^\/api\/uploads\/menu-/);

  // 5. RBAC, Tenant Isolation & PII/Secret log redaction
  const opExtRes = await fetch(`${baseUrl}/api/v1/admin/integrations/external`, {
    headers: headersOpA,
  });
  assert.equal(opExtRes.status, 403);

  const opTestMailRes = await fetch(`${baseUrl}/api/v1/admin/integrations/external/test-email`, {
    method: 'POST',
    headers: headersOpA,
    body: JSON.stringify({ to: 'a@b.com' }),
  });
  assert.equal(opTestMailRes.status, 403);

  const admExtARes = await fetch(`${baseUrl}/api/v1/admin/integrations/external`, {
    headers: headersAdminA,
  });
  assert.equal(admExtARes.status, 200);
  const admExtABody = await admExtARes.json();
  assert.equal(admExtABody.services.postalCode.metrics.totalCalls >= 2, true);
  assert.equal(admExtABody.services.email.metrics.liveCalls, 2);
  assert.equal(admExtABody.mapsPolicy.enabled, false);

  const admExtBRes = await fetch(`${baseUrl}/api/v1/admin/integrations/external`, {
    headers: headersAdminB,
  });
  assert.equal(admExtBRes.status, 200);
  const admExtBBody = await admExtBRes.json();
  assert.equal(admExtBBody.recentLogs.length, 0);
  assert.equal(admExtBBody.services.email.quota.dailyUsed, 0);
  assert.equal(admExtBBody.services.email.quota.accountQuotaReached, false);

  // Ensure NO raw email or secret leaked into external_integration_logs
  const leakRes = await pool.query(
    `SELECT id FROM external_integration_logs
     WHERE tenant_id = $1
       AND (
         sanitized_meta_json::text ILIKE $2
         OR sanitized_meta_json::text ILIKE $3
         OR sanitized_meta_json::text ILIKE $4
       )`,
    [tenantAId, `%${rawCustomerEmail}%`, `%${FAKE_RESEND_KEY}%`, `%${FAKE_CLOUD_SECRET}%`]
  );
  assert.equal(leakRes.rows.length, 0);
});
