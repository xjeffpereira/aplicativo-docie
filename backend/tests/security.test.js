import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';

import express from 'express';
import { createApp } from '../src/app.js';
import { validateEnv } from '../src/config/env.js';
import { requireSameTenant } from '../src/middleware/authMiddleware.js';
import { redactSensitive } from '../src/middleware/observabilityMiddleware.js';
import { hashPassword, signToken } from '../src/services/authService.js';
import { createOrder } from '../src/services/orderService.js';

const TEST_SECRET = '0123456789abcdef0123456789abcdef_secret';

function createSecurityMockDb(options = {}) {
  const state = {
    users: [
      { id: 1, name: 'Proprietária', email: 'owner@docie.com.br', password_hash: hashPassword('SenhaForte123!'), role: 'OWNER' },
      { id: 2, name: 'Admin', email: 'admin@docie.com.br', password_hash: hashPassword('SenhaForte123!'), role: 'ADMIN' },
      { id: 3, name: 'Gerente', email: 'manager@docie.com.br', password_hash: hashPassword('SenhaForte123!'), role: 'MANAGER' },
      { id: 4, name: 'Operador', email: 'operator@docie.com.br', password_hash: hashPassword('SenhaForte123!'), role: 'OPERATOR' },
      { id: 5, name: 'Cliente', email: 'cliente@docie.com.br', password_hash: hashPassword('SenhaForte123!'), role: 'CUSTOMER' },
    ],
    revoked_tokens: [],
    menu_items: [
      {
        id: 1,
        name: 'Bolo de Brigadeiro',
        category: 'Bolos',
        sale_price: 50,
        target_margin_pct: 60,
        prepared_quantity: 5,
        available: true,
      },
    ],
    menu_item_ingredients: [
      { menu_item_id: 1, stock_item_id: 1, quantity_required: 0.5, unit_cost: 20 },
    ],
    stock_items: [
      { id: 1, name: 'Chocolate', unit_cost: 20, quantity: 10 },
    ],
    service_areas: [
      {
        id: 1,
        neighborhood: 'Centro',
        city: 'São Paulo',
        delivery_fee: 8,
        free_shipping_min_order: 100,
        estimated_minutes: 35,
        active: true,
      },
    ],
    coupons: [
      {
        id: 1,
        code: 'ULTIMO1',
        description: 'Último uso',
        discount_type: 'FIXED',
        discount_value: 10,
        min_order_value: 10,
        max_discount_value: null,
        max_uses: 1,
        used_count: 0,
        expires_at: null,
        active: true,
      },
    ],
    orders: [
      {
        id: 99,
        order_code: 'DOC-PII001',
        customer_name: 'Maria Confidencial',
        customer_phone: '11999998888',
        service_area_id: 1,
        neighborhood_snapshot: 'Centro',
        address_street: 'Rua Privada Secreta',
        address_number: '999',
        address_complement: 'Apto 42',
        payment_method: 'PIX',
        pix_payload: '000201PIXTESTE',
        pix_txid: 'DOCPII001',
        notes: 'Interfone 42',
        coupon_code_snapshot: null,
        subtotal: 50,
        delivery_fee: 8,
        discount_amount: 0,
        total: 58,
        status: 'PENDENTE',
        stock_deducted: true,
        estimated_minutes: 35,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    ],
    order_items: [
      {
        id: 10,
        order_id: 99,
        menu_item_id: 1,
        item_name_snapshot: 'Bolo de Brigadeiro',
        unit_price_snapshot: 50,
        quantity: 1,
        line_total: 50,
      },
    ],
    store_settings: [
      {
        id: 1,
        store_name: 'Dociê',
        pix_enabled: true,
        pix_key_type: 'EMAIL',
        pix_key: 'pix@docie.com.br',
        pix_merchant_name: 'DOCIE',
        pix_merchant_city: 'SAO PAULO',
      },
    ],
    txEvents: [],
  };

  async function query(sql, params = []) {
    const q = sql.replace(/\s+/g, ' ').trim();

    if (options.failHealth && q === 'SELECT 1') {
      throw new Error('FATAL: password authentication failed for internal host 10.0.0.5');
    }
    if (options.failOrdersList && q.includes('FROM orders o')) {
      throw new Error('relation "internal_secret_audit" does not exist at pg line 4');
    }
    if (q === 'SELECT 1') return { rows: [{ '?column?': 1 }] };

    if (q === 'BEGIN' || q === 'COMMIT' || q === 'ROLLBACK') {
      state.txEvents.push(q);
      return { rows: [] };
    }

    if (q.startsWith('SELECT id, name, email, password_hash, role FROM users')) {
      const email = String(params[0]).toLowerCase();
      return { rows: state.users.filter((u) => u.email.toLowerCase() === email) };
    }

    if (q.startsWith('INSERT INTO revoked_tokens')) {
      state.revoked_tokens.push({ jti: params[0], expires_at: params[1] });
      return { rows: [] };
    }

    if (q.startsWith('SELECT 1 FROM revoked_tokens')) {
      return { rows: state.revoked_tokens.some((r) => r.jti === params[0]) ? [{ '?column?': 1 }] : [] };
    }

    if (q.includes('FROM orders o') && q.includes('WHERE UPPER(o.order_code) = $1')) {
      const code = String(params[0]).toUpperCase();
      return { rows: state.orders.filter((o) => o.order_code.toUpperCase() === code) };
    }

    if (q.includes('FROM orders o')) {
      return { rows: state.orders };
    }

    if (q.includes('FROM order_items') && q.includes('WHERE order_id = $1')) {
      return { rows: state.order_items.filter((i) => i.order_id === params[0]) };
    }

    if (q.includes('FROM order_items') && q.includes('ANY($1::int[])')) {
      return { rows: state.order_items.filter((i) => params[0].includes(i.order_id)) };
    }

    if (q.includes('FROM orders WHERE id = $1')) {
      return { rows: state.orders.filter((o) => o.id === Number(params[0])) };
    }

    if (q.startsWith('UPDATE orders SET status = $1')) {
      const order = state.orders.find((o) => o.id === Number(params[2]));
      if (order) {
        order.status = params[0];
        order.stock_deducted = params[1];
      }
      return { rows: order ? [order] : [] };
    }

    if (q.includes('FROM coupons WHERE UPPER(code) = $1')) {
      const code = String(params[0]).toUpperCase();
      return { rows: state.coupons.filter((c) => c.code.toUpperCase() === code) };
    }

    if (q.startsWith('UPDATE coupons SET used_count = used_count + 1')) {
      if (options.simulateExhaustedCoupon) {
        return { rows: [] };
      }
      const coupon = state.coupons.find(
        (c) => c.id === params[0] && c.active && (c.max_uses === null || c.used_count < c.max_uses)
      );
      if (!coupon) return { rows: [] };
      coupon.used_count += 1;
      return { rows: [{ id: coupon.id }] };
    }

    if (q.includes('FROM menu_items WHERE id = ANY($1::int[])')) {
      return { rows: state.menu_items.filter((m) => params[0].includes(m.id)) };
    }

    if (q.includes('FROM service_areas WHERE id = $1')) {
      return { rows: state.service_areas.filter((a) => a.id === Number(params[0])) };
    }

    if (q.startsWith('SELECT store_name') || q.startsWith('SELECT * FROM store_settings')) {
      return { rows: state.store_settings };
    }

    if (q.startsWith('INSERT INTO orders')) {
      const row = { id: state.orders.length + 100, order_code: params[0], total: params[17] };
      state.orders.push(row);
      return { rows: [row] };
    }

    if (q.startsWith('INSERT INTO order_items')) {
      const row = { id: state.order_items.length + 100, order_id: params[0], menu_item_id: params[1], quantity: params[4] };
      state.order_items.push(row);
      return { rows: [row] };
    }

    if (q.startsWith('SELECT * FROM coupons')) {
      return { rows: state.coupons };
    }

    if (q.startsWith('SELECT COUNT(*)::int AS') || q.startsWith('SELECT COALESCE(SUM')) {
      return {
        rows: [{
          total_revenue: 58,
          active_orders_count: 1,
          pending_orders_count: 1,
          low_stock_count: 0,
          promo_found_count: 0,
          pending_suggestions_count: 0,
        }],
      };
    }

    return { rows: [] };
  }

  return {
    state,
    query,
    async connect() {
      return { query, release() {} };
    },
  };
}

async function withTestServer(db, appOptions = {}, run) {
  const config = appOptions.config || {
    nodeEnv: 'test',
    isProduction: false,
    jwtSecret: TEST_SECRET,
    jwtTtlSeconds: 3600,
    corsOrigin: 'http://localhost:5173',
    rateLimitLoginMax: 10,
    rateLimitOrdersMax: 20,
    rateLimitTrackMax: 30,
  };
  const app = createApp(db, { disableRequestLogs: true, ...appOptions, config });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('Security Env: rejects missing, weak, or wildcard variables in production', () => {
  assert.throws(
    () => validateEnv({ NODE_ENV: 'production', JWT_SECRET: TEST_SECRET, CORS_ORIGIN: 'https://docie.app' }),
    /DATABASE_URL/
  );
  assert.throws(
    () => validateEnv({
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://u:p@db.example.com/docie',
      JWT_SECRET: 'docie-dev-secret-change-me',
      CORS_ORIGIN: 'https://docie.app',
    }),
    /JWT_SECRET/
  );
  assert.throws(
    () => validateEnv({
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://u:p@db.example.com/docie',
      JWT_SECRET: 'curta-demais',
      CORS_ORIGIN: 'https://docie.app',
    }),
    /JWT_SECRET/
  );
  assert.throws(
    () => validateEnv({
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://u:p@db.example.com/docie',
      JWT_SECRET: TEST_SECRET,
      CORS_ORIGIN: '*',
    }),
    /CORS_ORIGIN/
  );

  const valid = validateEnv({
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://u:p@db.example.com/docie',
    JWT_SECRET: TEST_SECRET,
    CORS_ORIGIN: 'https://docie.web.app,https://docie.firebaseapp.com',
  });
  assert.equal(valid.isProduction, true);
  assert.equal(valid.seedOnStartup, false);
});

test('Security Auth & Session: handles valid/invalid login, HttpOnly cookie, expiration, and revocation', async () => {
  const db = createSecurityMockDb();
  await withTestServer(db, {}, async (origin) => {
    const badRes = await fetch(`${origin}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@docie.com.br', password: 'errada' }),
    });
    assert.equal(badRes.status, 401);

    const loginRes = await fetch(`${origin}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@docie.com.br', password: 'SenhaForte123!' }),
    });
    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.headers.get('x-api-version'), 'v1');

    const setCookie = loginRes.headers.get('set-cookie') || '';
    assert.match(setCookie, /docie_session=/);
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Lax/i);
    const cookiePair = setCookie.split(';')[0];

    const { token } = await loginRes.json();
    assert.ok(token);

    // Cookie authentication works on /api/v1/auth/me
    const meRes = await fetch(`${origin}/api/v1/auth/me`, {
      headers: { Cookie: cookiePair },
    });
    assert.equal(meRes.status, 200);
    const meBody = await meRes.json();
    assert.equal(meBody.user.role, 'ADMIN');

    // Expired token is rejected with 401
    const expiredToken = signToken({ sub: 2, role: 'ADMIN', tenantId: 1 }, -10, TEST_SECRET);
    const expRes = await fetch(`${origin}/api/v1/admin/dashboard`, {
      headers: { Authorization: `Bearer ${expiredToken}` },
    });
    assert.equal(expRes.status, 401);

    // Logout revokes token jti and clears cookie
    const logoutRes = await fetch(`${origin}/api/v1/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(logoutRes.status, 200);
    assert.match(logoutRes.headers.get('set-cookie') || '', /Max-Age=0/);

    const afterLogoutMe = await fetch(`${origin}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(afterLogoutMe.status, 401);
    const afterLogoutBody = await afterLogoutMe.json();
    assert.equal(afterLogoutBody.code, 'SESSION_REVOKED');
  });
});

test('Security RBAC & Tenant Isolation: enforces role permissions and blocks cross-tenant access', async () => {
  const db = createSecurityMockDb();
  await withTestServer(db, {}, async (origin) => {
    const customerToken = signToken({ sub: 5, role: 'CUSTOMER', tenantId: 1 }, 3600, TEST_SECRET);
    const operatorToken = signToken({ sub: 4, role: 'OPERATOR', tenantId: 1 }, 3600, TEST_SECRET);
    const managerToken = signToken({ sub: 3, role: 'MANAGER', tenantId: 1 }, 3600, TEST_SECRET);
    const ownerToken = signToken({ sub: 1, role: 'OWNER', tenantId: 1 }, 3600, TEST_SECRET);

    // CUSTOMER forbidden on admin endpoints
    const custRes = await fetch(`${origin}/api/v1/admin/dashboard`, {
      headers: { Authorization: `Bearer ${customerToken}` },
    });
    assert.equal(custRes.status, 403);

    // OPERATOR can read orders and update status, but cannot delete menu or read PIX settings
    const opOrders = await fetch(`${origin}/api/v1/admin/orders`, {
      headers: { Authorization: `Bearer ${operatorToken}` },
    });
    assert.equal(opOrders.status, 200);

    const opPatch = await fetch(`${origin}/api/v1/admin/orders/99/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${operatorToken}` },
      body: JSON.stringify({ status: 'CONFIRMADO' }),
    });
    assert.equal(opPatch.status, 200);

    const opDeleteMenu = await fetch(`${origin}/api/v1/admin/menu/1`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${operatorToken}` },
    });
    assert.equal(opDeleteMenu.status, 403);

    const opPix = await fetch(`${origin}/api/v1/admin/settings/pix`, {
      headers: { Authorization: `Bearer ${operatorToken}` },
    });
    assert.equal(opPix.status, 403);

    // MANAGER can access coupons, but cannot access ADMIN_ONLY PIX settings
    const mgrCoupons = await fetch(`${origin}/api/v1/admin/coupons`, {
      headers: { Authorization: `Bearer ${managerToken}` },
    });
    assert.equal(mgrCoupons.status, 200);

    const mgrPix = await fetch(`${origin}/api/v1/admin/settings/pix`, {
      headers: { Authorization: `Bearer ${managerToken}` },
    });
    assert.equal(mgrPix.status, 403);

    // OWNER can access ADMIN_ONLY settings
    const ownerPix = await fetch(`${origin}/api/v1/admin/settings/pix`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(ownerPix.status, 200);
  });

  // Tenant isolation guard test
  const tenantApp = express();
  tenantApp.use((req, _res, next) => {
    req.user = { sub: 10, role: 'ADMIN', tenantId: Number(req.headers['x-user-tenant'] || 1) };
    next();
  });
  tenantApp.get(
    '/tenants/:tenantId/orders',
    requireSameTenant((req) => req.params.tenantId),
    (_req, res) => res.json({ ok: true })
  );
  const server = http.createServer(tenantApp);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();
  try {
    const crossTenant = await fetch(`http://127.0.0.1:${port}/tenants/2/orders`, {
      headers: { 'x-user-tenant': '1' },
    });
    assert.equal(crossTenant.status, 403);
    assert.equal((await crossTenant.json()).code, 'TENANT_FORBIDDEN');

    const sameTenant = await fetch(`http://127.0.0.1:${port}/tenants/2/orders`, {
      headers: { 'x-user-tenant': '2' },
    });
    assert.equal(sameTenant.status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Security API Hardening: rate limit, validation, PII masking, safe errors, and security headers', async () => {
  const db = createSecurityMockDb();
  await withTestServer(
    db,
    { rateLimits: { login: { max: 2, windowMs: 60000 } } },
    async (origin) => {
      // Rate limit kicks in on 3rd attempt
      await fetch(`${origin}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin@docie.com.br', password: 'errada' }),
      });
      await fetch(`${origin}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin@docie.com.br', password: 'errada' }),
      });
      const limitedRes = await fetch(`${origin}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin@docie.com.br', password: 'errada' }),
      });
      assert.equal(limitedRes.status, 429);
      assert.ok(limitedRes.headers.get('retry-after'));
      assert.equal((await limitedRes.json()).code, 'RATE_LIMIT_EXCEEDED');

      // Security headers present
      assert.equal(limitedRes.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(limitedRes.headers.get('x-frame-options'), 'DENY');
      assert.equal(limitedRes.headers.get('x-powered-by'), null);
      assert.ok(limitedRes.headers.get('x-request-id'));

      // Payload validation rejects invalid payment method and non-positive quantity
      const invalidOrderRes = await fetch(`${origin}/api/v1/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerName: 'A',
          customerPhone: '123',
          serviceAreaId: 1,
          addressStreet: 'Rua A',
          addressNumber: '10',
          paymentMethod: 'CRYPTO',
          items: [{ menuItemId: 1, quantity: 0 }],
        }),
      });
      assert.equal(invalidOrderRes.status, 400);
      assert.equal((await invalidOrderRes.json()).code, 'VALIDATION_ERROR');

      // Track order masks PII (no phone, name, or street/number exposed)
      const trackRes = await fetch(`${origin}/api/v1/orders/track/DOC-PII001`);
      assert.equal(trackRes.status, 200);
      const { order } = await trackRes.json();
      assert.equal(order.order_code, 'DOC-PII001');
      assert.equal(order.delivery_summary, 'Entrega em Centro');
      assert.equal(order.customer_name, undefined);
      assert.equal(order.customer_phone, undefined);
      assert.equal(order.address_street, undefined);
      assert.equal(order.address_number, undefined);
      assert.equal(order.notes, undefined);
    }
  );

  // Health & 500 handler never leak internal DB strings
  const failingDb = createSecurityMockDb({ failHealth: true, failOrdersList: true });
  await withTestServer(failingDb, {}, async (origin) => {
    const healthRes = await fetch(`${origin}/api/v1/health`);
    assert.equal(healthRes.status, 503);
    const healthBody = await healthRes.json();
    assert.equal(healthBody.ok, false);
    assert.equal(healthBody.database, 'unavailable');
    assert.equal(healthBody.error, undefined);

    const adminToken = signToken({ sub: 2, role: 'ADMIN', tenantId: 1 }, 3600, TEST_SECRET);
    const errRes = await fetch(`${origin}/api/v1/admin/orders`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(errRes.status, 500);
    const errBody = await errRes.json();
    assert.equal(errBody.code, 'INTERNAL_ERROR');
    assert.equal(errBody.error, 'Erro interno do servidor.');
    assert.ok(errBody.requestId);
    assert.doesNotMatch(JSON.stringify(errBody), /internal_secret_audit/);
  });
});

test('Security Concurrency & Redaction: coupon max_uses race aborts with 409 and logs redact secrets', async () => {
  const db = createSecurityMockDb({ simulateExhaustedCoupon: true });

  await assert.rejects(
    () =>
      createOrder(db, {
        customerName: 'Cliente Teste',
        customerPhone: '11999990000',
        serviceAreaId: 1,
        addressStreet: 'Rua das Flores',
        addressNumber: '100',
        paymentMethod: 'PIX',
        couponCode: 'ULTIMO1',
        items: [{ menuItemId: 1, quantity: 1 }],
      }),
    (err) => err.status === 409 && err.code === 'COUPON_EXHAUSTED'
  );
  assert.ok(db.state.txEvents.includes('ROLLBACK'));

  const redacted = redactSensitive({
    requestId: 'req-1',
    password: 'secret-password',
    token: 'jwt-value',
    nested: {
      pix_key: '12345678900',
      customer_phone: '11999998888',
      webhook_secret: 'whsec_123',
      safeField: 'visivel',
    },
  });
  assert.equal(redacted.password, '[REDACTED]');
  assert.equal(redacted.token, '[REDACTED]');
  assert.equal(redacted.nested.pix_key, '[REDACTED]');
  assert.equal(redacted.nested.customer_phone, '[REDACTED]');
  assert.equal(redacted.nested.webhook_secret, '[REDACTED]');
  assert.equal(redacted.nested.safeField, 'visivel');
});

test('Security Regressions: case-insensitive RBAC, anti-spoof rate limit, fail-closed revocation, CSRF, and post-commit QR', async () => {
  const db = createSecurityMockDb();
  const managerToken = signToken({ sub: 3, role: 'MANAGER', tenantId: 1 }, 3600, TEST_SECRET);
  const operatorToken = signToken({ sub: 4, role: 'OPERATOR', tenantId: 1 }, 3600, TEST_SECRET);

  // 1. RBAC case-sensitivity & trailing slash + cookie CSRF protection
  await withTestServer(db, {}, async (origin) => {
    const bypassUpper1 = await fetch(`${origin}/api/v1/admin/Settings/pix`, {
      headers: { Authorization: `Bearer ${managerToken}` },
    });
    assert.equal(bypassUpper1.status, 403);

    const bypassUpper2 = await fetch(`${origin}/api/v1/admin/SETTINGS/pix/`, {
      headers: { Authorization: `Bearer ${managerToken}` },
    });
    assert.equal(bypassUpper2.status, 403);

    const bypassIntegrations = await fetch(`${origin}/api/v1/admin/Integrations/ifood`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${managerToken}` },
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(bypassIntegrations.status, 403);

    // CSRF checks on cookie-authenticated mutations
    const evilOriginRes = await fetch(`${origin}/api/v1/admin/orders/99/status`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `docie_session=${encodeURIComponent(operatorToken)}`,
        Origin: 'https://evil.example',
      },
      body: JSON.stringify({ status: 'CONFIRMADO' }),
    });
    assert.equal(evilOriginRes.status, 403);
    assert.equal((await evilOriginRes.json()).code, 'CSRF_REJECTED');

    const missingOriginRes = await fetch(`${origin}/api/v1/admin/orders/99/status`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `docie_session=${encodeURIComponent(operatorToken)}`,
      },
      body: JSON.stringify({ status: 'CONFIRMADO' }),
    });
    assert.equal(missingOriginRes.status, 403);
    assert.equal((await missingOriginRes.json()).code, 'CSRF_REJECTED');

    const allowedOriginRes = await fetch(`${origin}/api/v1/admin/orders/99/status`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `docie_session=${encodeURIComponent(operatorToken)}`,
        Origin: 'http://localhost:5173',
      },
      body: JSON.stringify({ status: 'CONFIRMADO' }),
    });
    assert.equal(allowedOriginRes.status, 200);

    // Bearer without Origin still succeeds for API clients
    const bearerNoOriginRes = await fetch(`${origin}/api/v1/admin/orders/99/status`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${operatorToken}`,
      },
      body: JSON.stringify({ status: 'EM_PREPARO' }),
    });
    assert.equal(bearerNoOriginRes.status, 200);
  });

  // 2. Anti-spoofing rate limit (trustCloudflare false vs true)
  await withTestServer(
    db,
    { trustCloudflare: false, rateLimits: { login: { max: 2, windowMs: 60000 } } },
    async (origin) => {
      for (let i = 1; i <= 2; i += 1) {
        const res = await fetch(`${origin}/api/v1/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': `198.51.100.${i}` },
          body: JSON.stringify({ email: 'admin@docie.com.br', password: 'errada' }),
        });
        assert.equal(res.status, 401);
      }
      const blocked = await fetch(`${origin}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.99' },
        body: JSON.stringify({ email: 'admin@docie.com.br', password: 'errada' }),
      });
      assert.equal(blocked.status, 429);
    }
  );

  await withTestServer(
    db,
    { trustCloudflare: true, rateLimits: { login: { max: 1, windowMs: 60000 } } },
    async (origin) => {
      const ip1 = await fetch(`${origin}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.10' },
        body: JSON.stringify({ email: 'admin@docie.com.br', password: 'errada' }),
      });
      assert.equal(ip1.status, 401);

      const ip2 = await fetch(`${origin}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.11' },
        body: JSON.stringify({ email: 'admin@docie.com.br', password: 'errada' }),
      });
      assert.equal(ip2.status, 401);
    }
  );

  // 3. Session revocation fails closed on unexpected DB errors
  const brokenRevocationDb = createSecurityMockDb();
  const origQuery = brokenRevocationDb.query;
  brokenRevocationDb.query = async (sql, params) => {
    if (sql.includes('FROM revoked_tokens')) {
      const err = new Error('connection reset by peer');
      err.code = 'ECONNRESET';
      throw err;
    }
    return origQuery(sql, params);
  };
  await withTestServer(brokenRevocationDb, {}, async (origin) => {
    const adminToken = signToken({ sub: 2, role: 'ADMIN', tenantId: 1 }, 3600, TEST_SECRET);
    const res = await fetch(`${origin}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(res.status, 500);
    assert.equal((await res.json()).code, 'INTERNAL_ERROR');
  });

  // 4. PIX QR Code PNG is generated after transaction COMMIT
  const orderDb = createSecurityMockDb();
  const created = await createOrder(orderDb, {
    customerName: 'Cliente Regressao',
    customerPhone: '11988887777',
    serviceAreaId: 1,
    addressStreet: 'Rua Segura',
    addressNumber: '50',
    paymentMethod: 'PIX',
    items: [{ menuItemId: 1, quantity: 1 }],
  });
  assert.ok(orderDb.state.txEvents.includes('COMMIT'));
  assert.match(created.pix?.qrCodeDataUrl || '', /^data:image\/png;base64,/);
});
