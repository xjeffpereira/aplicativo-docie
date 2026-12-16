import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';

import { createApp } from '../src/app.js';
import { hashPassword } from '../src/services/authService.js';
import { propagateOrderStatusToChannel } from '../src/services/channels/channelSyncService.js';

const TEST_SECRET = 'tenant-isolation-secret-with-32-plus-chars!';

/**
 * Multi-tenant in-memory PostgreSQL double enforcing tenant_id isolation,
 * composite unique constraints (tenant_id, key), and user_tenants resolution.
 */
function createMultiTenantMockDb() {
  const pwHash = hashPassword('SenhaForte123!');
  const state = {
    tenants: [
      { id: 1, slug: 'docie-principal', name: 'Dociê Principal', active: true },
      { id: 2, slug: 'docie-filial', name: 'Dociê Filial', active: true },
      { id: 3, slug: 'docie-suspensa', name: 'Dociê Suspensa', active: false },
    ],
    users: [
      { id: 1, name: 'Admin Loja 1', email: 'loja1@docie.com.br', password_hash: pwHash, role: 'ADMIN' },
      { id: 2, name: 'Admin Loja 2', email: 'loja2@docie.com.br', password_hash: pwHash, role: 'ADMIN' },
      { id: 3, name: 'Inativo Loja 2', email: 'inativo@docie.com.br', password_hash: pwHash, role: 'OWNER' },
      { id: 4, name: 'Suspenso Loja 3', email: 'suspensa@docie.com.br', password_hash: pwHash, role: 'OWNER' },
    ],
    user_tenants: [
      { user_id: 1, tenant_id: 1, role: 'OWNER', is_default: true, active: true },
      { user_id: 2, tenant_id: 2, role: 'OWNER', is_default: true, active: true },
      { user_id: 3, tenant_id: 2, role: 'OWNER', is_default: true, active: false },
      { user_id: 4, tenant_id: 3, role: 'OWNER', is_default: true, active: true },
    ],
    stock_items: [
      { id: 101, tenant_id: 1, name: 'Cacau Loja 1', sku: 'CACAU-01', category: 'Chocolates', unit: 'kg', quantity: 10, min_quantity: 2, unit_cost: 40, reference_cost: 40, is_promotion_found: false },
      { id: 201, tenant_id: 2, name: 'Cacau Loja 2', sku: 'CACAU-01', category: 'Chocolates', unit: 'kg', quantity: 20, min_quantity: 3, unit_cost: 55, reference_cost: 55, is_promotion_found: false },
    ],
    stock_movements: [],
    stock_price_quotes: [],
    menu_items: [
      { id: 11, tenant_id: 1, name: 'Trufa Loja 1', category: 'Doces', sale_price: 12, target_margin_pct: 60, prepared_quantity: 5, available: true, featured: true, inventory_mode: 'HYBRID' },
      { id: 21, tenant_id: 2, name: 'Trufa Loja 2', category: 'Doces', sale_price: 18, target_margin_pct: 60, prepared_quantity: 8, available: true, featured: true, inventory_mode: 'HYBRID' },
    ],
    menu_item_ingredients: [
      { id: 1, menu_item_id: 11, stock_item_id: 101, quantity_required: 0.1 },
      { id: 2, menu_item_id: 21, stock_item_id: 201, quantity_required: 0.15 },
    ],
    price_suggestions: [
      { id: 301, tenant_id: 1, menu_item_id: 11, trigger_stock_item_id: 101, previous_cost: 4, new_cost: 4.5, current_sale_price: 12, suggested_sale_price: 13.5, price_diff: 1.5, price_diff_pct: 12.5, suggestion_type: 'COST_INCREASE', reason: 'Loja 1', status: 'PENDING', created_at: new Date().toISOString() },
      { id: 302, tenant_id: 2, menu_item_id: 21, trigger_stock_item_id: 201, previous_cost: 8, new_cost: 9, current_sale_price: 18, suggested_sale_price: 22.5, price_diff: 4.5, price_diff_pct: 25, suggestion_type: 'COST_INCREASE', reason: 'Loja 2', status: 'PENDING', created_at: new Date().toISOString() },
    ],
    service_areas: [
      { id: 401, tenant_id: 1, neighborhood: 'Centro', city: 'São Paulo', delivery_fee: 7, free_shipping_min_order: 80, estimated_minutes: 30, active: true },
      { id: 402, tenant_id: 2, neighborhood: 'Centro', city: 'Campinas', delivery_fee: 10, free_shipping_min_order: 90, estimated_minutes: 35, active: true },
    ],
    coupons: [
      { id: 501, tenant_id: 1, code: 'BEMVINDO', description: 'Loja 1', discount_type: 'FIXED', discount_value: 5, min_order_value: 10, max_discount_value: null, max_uses: null, used_count: 0, expires_at: null, active: true },
      { id: 502, tenant_id: 2, code: 'BEMVINDO', description: 'Loja 2', discount_type: 'FIXED', discount_value: 9, min_order_value: 10, max_discount_value: null, max_uses: null, used_count: 0, expires_at: null, active: true },
    ],
    orders: [
      { id: 601, tenant_id: 1, order_code: 'DOC-T10001', service_area_id: 401, customer_name: 'Ana L1', customer_phone: '11911111111', neighborhood_snapshot: 'Centro', status: 'PENDENTE', stock_deducted: true, total: 19, created_at: new Date().toISOString() },
      { id: 602, tenant_id: 2, order_code: 'DOC-T20001', service_area_id: 402, customer_name: 'Bruno L2', customer_phone: '19922222222', neighborhood_snapshot: 'Centro', status: 'PENDENTE', stock_deducted: true, total: 28, created_at: new Date().toISOString() },
    ],
    order_items: [
      { id: 1, order_id: 601, menu_item_id: 11, item_name_snapshot: 'Trufa Loja 1', unit_price_snapshot: 12, quantity: 1, line_total: 12 },
      { id: 2, order_id: 602, menu_item_id: 21, item_name_snapshot: 'Trufa Loja 2', unit_price_snapshot: 18, quantity: 1, line_total: 18 },
    ],
    store_settings: [
      { id: 1, tenant_id: 1, store_name: 'Dociê Loja 1', store_type: 'CONFEITARIA', store_subtitle: 'Sub 1', store_description: 'Desc 1', logo_url: null, theme_preset: 'patisserie', theme_accent: null, theme_radius: 'medium', theme_font_style: 'editorial', pix_enabled: true, pix_key_type: 'EMAIL', pix_key: 'pix-loja1@docie.com.br', pix_merchant_name: 'DOCIE 1', pix_merchant_city: 'SAO PAULO' },
      { id: 2, tenant_id: 2, store_name: 'Dociê Loja 2', store_type: 'CONFEITARIA', store_subtitle: 'Sub 2', store_description: 'Desc 2', logo_url: null, theme_preset: 'cocoa', theme_accent: null, theme_radius: 'medium', theme_font_style: 'editorial', pix_enabled: true, pix_key_type: 'EMAIL', pix_key: 'pix-loja2@docie.com.br', pix_merchant_name: 'DOCIE 2', pix_merchant_city: 'CAMPINAS' },
    ],
    channel_integrations: [
      { id: 1, tenant_id: 1, provider: 'IFOOD', display_name: 'iFood', enabled: true, sandbox_mode: true, receive_mode: 'HYBRID', merchant_id: 'm-1', credentials_json: {}, commission_pct: 23, safety_buffer: 2, resume_margin: 2, auto_accept: false, auto_pause_out_of_stock: false },
      { id: 2, tenant_id: 2, provider: 'IFOOD', display_name: 'iFood', enabled: true, sandbox_mode: true, receive_mode: 'HYBRID', merchant_id: 'm-2', credentials_json: {}, commission_pct: 20, safety_buffer: 3, resume_margin: 2, auto_accept: true, auto_pause_out_of_stock: false },
    ],
    channel_sync_queue: [],
    channel_events: [],
    revoked_tokens: [],
  };

  let nextId = 1000;

  async function query(sql, params = []) {
    const q = sql.replace(/\s+/g, ' ').trim();

    if (q === 'SELECT 1' || q === 'BEGIN' || q === 'COMMIT' || q === 'ROLLBACK') {
      return { rows: q === 'SELECT 1' ? [{ '?column?': 1 }] : [] };
    }

    if (q.startsWith('SELECT id, name, email, password_hash, role FROM users')) {
      const email = String(params[0]).toLowerCase();
      return { rows: state.users.filter((u) => u.email.toLowerCase() === email) };
    }

    if (q.includes('FROM user_tenants ut JOIN tenants t')) {
      const userId = Number(params[0]);
      const rows = state.user_tenants
        .filter((ut) => ut.user_id === userId)
        .map((ut) => {
          const t = state.tenants.find((tn) => tn.id === ut.tenant_id);
          return t
            ? {
                tenant_id: ut.tenant_id,
                role: ut.role,
                membership_active: ut.active,
                tenant_active: t.active,
                slug: t.slug,
                name: t.name,
              }
            : null;
        })
        .filter(Boolean);
      return { rows };
    }

    if (q.includes('SELECT id FROM tenants WHERE LOWER(slug)')) {
      const slug = String(params[0]).toLowerCase();
      return { rows: state.tenants.filter((t) => t.slug.toLowerCase() === slug && t.active) };
    }

    if (q.includes('SELECT 1 FROM revoked_tokens')) {
      return { rows: [] };
    }

    // Stock
    if (q.startsWith('SELECT *, (quantity <= min_quantity) AS is_low_stock FROM stock_items WHERE tenant_id = $1')) {
      return { rows: state.stock_items.filter((s) => s.tenant_id === Number(params[0])) };
    }
    if (q.startsWith('SELECT * FROM stock_items WHERE id = $1 AND tenant_id = $2')) {
      return { rows: state.stock_items.filter((s) => s.id === Number(params[0]) && s.tenant_id === Number(params[1])) };
    }
    if (q.startsWith('SELECT id FROM stock_items WHERE id = ANY($1::int[]) AND tenant_id = $2')) {
      const ids = params[0];
      const tenantId = Number(params[1]);
      return { rows: state.stock_items.filter((s) => ids.includes(s.id) && s.tenant_id === tenantId).map((s) => ({ id: s.id })) };
    }
    if (q.startsWith('INSERT INTO stock_items')) {
      const sku = params[1];
      const tenantId = Number(params[12]);
      if (sku && state.stock_items.some((s) => s.tenant_id === tenantId && s.sku === sku)) {
        const err = new Error('duplicate key value violates unique constraint');
        err.code = '23505';
        throw err;
      }
      const row = {
        id: ++nextId,
        name: params[0],
        sku,
        category: params[2],
        unit: params[3],
        quantity: params[4],
        min_quantity: params[5],
        unit_cost: params[6],
        reference_cost: params[7],
        tenant_id: tenantId,
      };
      state.stock_items.push(row);
      return { rows: [row] };
    }
    if (q.startsWith('DELETE FROM stock_items WHERE id = $1 AND tenant_id = $2')) {
      const idx = state.stock_items.findIndex((s) => s.id === Number(params[0]) && s.tenant_id === Number(params[1]));
      if (idx === -1) return { rows: [] };
      const [removed] = state.stock_items.splice(idx, 1);
      return { rows: [{ id: removed.id }] };
    }

    // Menu
    if (q.startsWith('SELECT * FROM menu_items WHERE tenant_id = $1')) {
      return { rows: state.menu_items.filter((m) => m.tenant_id === Number(params[0])) };
    }
    if (q.includes('FROM menu_item_ingredients mii JOIN stock_items si') && q.includes('WHERE si.tenant_id = $1')) {
      const tenantId = Number(params[0]);
      return {
        rows: state.menu_item_ingredients
          .filter((mii) => state.stock_items.some((s) => s.id === mii.stock_item_id && s.tenant_id === tenantId))
          .map((mii) => {
            const s = state.stock_items.find((st) => st.id === mii.stock_item_id);
            return { ...mii, stock_name: s.name, stock_unit: s.unit, stock_unit_cost: s.unit_cost };
          }),
      };
    }
    if (q.includes('FROM menu_item_ingredients mii JOIN stock_items si') && q.includes('WHERE mii.menu_item_id = $1 AND si.tenant_id = $2')) {
      return {
        rows: state.menu_item_ingredients
          .filter((mii) => mii.menu_item_id === Number(params[0]))
          .filter((mii) => state.stock_items.some((s) => s.id === mii.stock_item_id && s.tenant_id === Number(params[1])))
          .map((mii) => {
            const s = state.stock_items.find((st) => st.id === mii.stock_item_id);
            return { quantity_required: mii.quantity_required, unit_cost: s.unit_cost };
          }),
      };
    }
    if (q.startsWith('INSERT INTO menu_items')) {
      const row = { id: ++nextId, name: params[0], category: params[1], sale_price: params[3], target_margin_pct: params[4], tenant_id: Number(params[10]) };
      state.menu_items.push(row);
      return { rows: [row] };
    }
    if (q.startsWith('DELETE FROM menu_items WHERE id = $1 AND tenant_id = $2')) {
      const idx = state.menu_items.findIndex((m) => m.id === Number(params[0]) && m.tenant_id === Number(params[1]));
      if (idx === -1) return { rows: [] };
      const [removed] = state.menu_items.splice(idx, 1);
      return { rows: [{ id: removed.id }] };
    }

    // Orders & Dashboard
    if (q.startsWith('SELECT status, COUNT(*)::int AS count FROM orders WHERE tenant_id = $1')) {
      const tenantOrders = state.orders.filter((o) => o.tenant_id === Number(params[0]));
      return { rows: [{ status: 'PENDENTE', count: tenantOrders.length }] };
    }
    if (q.includes('FROM orders WHERE tenant_id = $1')) {
      const tenantOrders = state.orders.filter((o) => o.tenant_id === Number(params[0]));
      const total = tenantOrders.reduce((s, o) => s + Number(o.total), 0);
      return { rows: [{ total_revenue: total, active_orders_count: tenantOrders.length, pending_orders_count: tenantOrders.length }] };
    }
    if (q.includes('FROM orders o LEFT JOIN service_areas sa') && q.includes('WHERE o.tenant_id = $1')) {
      return { rows: state.orders.filter((o) => o.tenant_id === Number(params[0])) };
    }
    if (q.includes('FROM orders WHERE id = $1 AND tenant_id = $2')) {
      return { rows: state.orders.filter((o) => o.id === Number(params[0]) && o.tenant_id === Number(params[1])) };
    }
    if (q.startsWith('UPDATE orders SET status = $1') && q.includes('WHERE id = $3 AND tenant_id = $4')) {
      const order = state.orders.find((o) => o.id === Number(params[2]) && o.tenant_id === Number(params[3]));
      if (!order) return { rows: [] };
      order.status = params[0];
      return { rows: [order] };
    }
    if (q.startsWith('SELECT * FROM order_items WHERE order_id = ANY($1::int[])')) {
      return { rows: state.order_items.filter((i) => params[0].includes(i.order_id)) };
    }

    // Suggestions
    if (q.includes('FROM price_suggestions ps') && q.includes('ps.tenant_id = $1')) {
      return { rows: state.price_suggestions.filter((p) => p.tenant_id === Number(params[0])) };
    }
    if (q.startsWith('UPDATE price_suggestions SET status = \'DISMISSED\'') && q.includes('WHERE id = $1 AND tenant_id = $2')) {
      const sug = state.price_suggestions.find((p) => p.id === Number(params[0]) && p.tenant_id === Number(params[1]));
      if (!sug) return { rows: [] };
      sug.status = 'DISMISSED';
      return { rows: [sug] };
    }

    // Service areas
    if (q.startsWith('SELECT * FROM service_areas WHERE tenant_id = $1')) {
      return { rows: state.service_areas.filter((a) => a.tenant_id === Number(params[0])) };
    }
    if (q.startsWith('INSERT INTO service_areas')) {
      const neighborhood = params[0];
      const tenantId = Number(params[7]);
      if (state.service_areas.some((a) => a.tenant_id === tenantId && a.neighborhood === neighborhood)) {
        const err = new Error('duplicate neighborhood');
        err.code = '23505';
        throw err;
      }
      const row = { id: ++nextId, neighborhood, city: params[1], delivery_fee: params[2], tenant_id: tenantId, active: true };
      state.service_areas.push(row);
      return { rows: [row] };
    }
    if (q.startsWith('DELETE FROM service_areas WHERE id = $1 AND tenant_id = $2')) {
      const idx = state.service_areas.findIndex((a) => a.id === Number(params[0]) && a.tenant_id === Number(params[1]));
      if (idx === -1) return { rows: [] };
      const [removed] = state.service_areas.splice(idx, 1);
      return { rows: [{ id: removed.id }] };
    }

    // Coupons
    if (q.startsWith('SELECT * FROM coupons WHERE tenant_id = $1')) {
      return { rows: state.coupons.filter((c) => c.tenant_id === Number(params[0])) };
    }
    if (q.startsWith('INSERT INTO coupons')) {
      const code = params[0];
      const tenantId = Number(params[9]);
      if (state.coupons.some((c) => c.tenant_id === tenantId && c.code === code)) {
        const err = new Error('duplicate coupon');
        err.code = '23505';
        throw err;
      }
      const row = { id: ++nextId, code, description: params[1], discount_type: params[2], discount_value: params[3], tenant_id: tenantId, active: true };
      state.coupons.push(row);
      return { rows: [row] };
    }
    if (q.startsWith('DELETE FROM coupons WHERE id = $1 AND tenant_id = $2')) {
      const idx = state.coupons.findIndex((c) => c.id === Number(params[0]) && c.tenant_id === Number(params[1]));
      if (idx === -1) return { rows: [] };
      const [removed] = state.coupons.splice(idx, 1);
      return { rows: [{ id: removed.id }] };
    }

    // Store settings & PIX
    if (q.startsWith('SELECT * FROM store_settings WHERE tenant_id = $1')) {
      return { rows: state.store_settings.filter((s) => s.tenant_id === Number(params[0])) };
    }
    if (q.startsWith('SELECT store_name, store_type') && q.includes('WHERE tenant_id = $1')) {
      return { rows: state.store_settings.filter((s) => s.tenant_id === Number(params[0])) };
    }
    if (q.startsWith('INSERT INTO store_settings')) {
      const tenantId = Number(params[params.length - 1]);
      const target = state.store_settings.find((s) => s.tenant_id === tenantId);
      if (target && q.includes('pix_key')) {
        target.pix_key = params[3];
      } else if (target) {
        target.store_name = params[0];
      }
      return { rows: target ? [target] : [] };
    }

    // Integrations
    if (q.startsWith('SELECT * FROM channel_integrations WHERE tenant_id = $1')) {
      return { rows: state.channel_integrations.filter((i) => i.tenant_id === Number(params[0])) };
    }
    if (q.startsWith('SELECT * FROM channel_integrations WHERE provider = $1 AND merchant_id = $2')) {
      return {
        rows: state.channel_integrations.filter(
          (i) => i.provider === params[0] && i.merchant_id === params[1]
        ),
      };
    }
    if (q.startsWith('SELECT * FROM channel_integrations WHERE provider = $1 AND tenant_id = $2')) {
      return {
        rows: state.channel_integrations.filter(
          (i) => i.provider === params[0] && i.tenant_id === Number(params[1])
        ),
      };
    }
    if (q.startsWith('UPDATE channel_integrations SET last_error = $2 WHERE id = $1')) {
      const target = state.channel_integrations.find((i) => i.id === Number(params[0]));
      if (target) target.last_error = params[1];
      return { rows: [] };
    }

    // Dashboard counts
    if (q.includes('FROM stock_items WHERE quantity <= min_quantity AND tenant_id = $1')) {
      return { rows: [{ low_stock_count: 0 }] };
    }
    if (q.includes('FROM stock_items WHERE is_promotion_found = TRUE AND tenant_id = $1')) {
      return { rows: [{ promo_found_count: 0 }] };
    }
    if (q.includes('FROM price_suggestions WHERE status = \'PENDING\' AND tenant_id = $1')) {
      return { rows: [{ pending_suggestions_count: state.price_suggestions.filter((p) => p.tenant_id === Number(params[0])).length }] };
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

test('Multi-Tenant Isolation: resolves tenant from session, blocks cross-tenant access/spoofing, and allows per-tenant unique keys', async () => {
  const db = createMultiTenantMockDb();
  const app = createApp(db, {
    disableRequestLogs: true,
    config: {
      nodeEnv: 'test',
      isProduction: false,
      jwtSecret: TEST_SECRET,
      jwtTtlSeconds: 3600,
      corsOrigin: 'http://localhost:5173',
      defaultTenantId: 1,
      rateLimitLoginMax: 50,
    },
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}/api/v1`;

  try {
    // 1. Login resolves tenantId from user_tenants (ignores spoofed tenantId in login body if unauthorized)
    const spoofLoginRes = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'loja1@docie.com.br', password: 'SenhaForte123!', tenantId: 2 }),
    });
    assert.equal(spoofLoginRes.status, 403);
    assert.equal((await spoofLoginRes.json()).code, 'TENANT_ACCESS_DENIED');

    const login1Res = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'loja1@docie.com.br', password: 'SenhaForte123!' }),
    });
    assert.equal(login1Res.status, 200);
    const login1 = await login1Res.json();
    assert.equal(login1.user.tenantId, 1);

    const login2Res = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'loja2@docie.com.br', password: 'SenhaForte123!' }),
    });
    assert.equal(login2Res.status, 200);
    const login2 = await login2Res.json();
    assert.equal(login2.user.tenantId, 2);

    const h1 = { Authorization: `Bearer ${login1.token}`, 'Content-Type': 'application/json' };
    const h2 = { Authorization: `Bearer ${login2.token}`, 'Content-Type': 'application/json' };

    // 2. Spoofing tenantId via query/body/header cannot read or mutate Loja 2 data from Loja 1 session
    const t1StockRes = await fetch(`${baseUrl}/admin/stock?tenantId=2`, {
      headers: { ...h1, 'X-Tenant-Id': '2' },
    });
    assert.equal(t1StockRes.status, 200);
    const t1Stock = await t1StockRes.json();
    assert.equal(t1Stock.items.length, 1);
    assert.equal(t1Stock.items[0].name, 'Cacau Loja 1');

    // Cross-tenant stock DELETE / PUT fails with 404
    const crossDeleteStock = await fetch(`${baseUrl}/admin/stock/201`, { method: 'DELETE', headers: h1 });
    assert.equal(crossDeleteStock.status, 404);
    assert.equal(db.state.stock_items.some((s) => s.id === 201), true);

    // Cross-tenant order status PATCH fails with 404
    const crossPatchOrder = await fetch(`${baseUrl}/admin/orders/602/status`, {
      method: 'PATCH',
      headers: h1,
      body: JSON.stringify({ status: 'CONFIRMADO', tenantId: 2 }),
    });
    assert.equal(crossPatchOrder.status, 404);
    assert.equal(db.state.orders.find((o) => o.id === 602).status, 'PENDENTE');

    // Cross-tenant ingredient link inside menu POST is blocked with 400
    const crossIngredientMenu = await fetch(`${baseUrl}/admin/menu`, {
      method: 'POST',
      headers: h1,
      body: JSON.stringify({
        name: 'Doce Cruzado',
        salePrice: 25,
        ingredients: [{ stockItemId: 201, quantityRequired: 0.2 }],
      }),
    });
    assert.equal(crossIngredientMenu.status, 400);

    // Cross-tenant suggestion dismiss & coupon delete & service-area delete fail with 404
    assert.equal((await fetch(`${baseUrl}/admin/suggestions/302/dismiss`, { method: 'POST', headers: h1 })).status, 404);
    assert.equal((await fetch(`${baseUrl}/admin/coupons/502`, { method: 'DELETE', headers: h1 })).status, 404);
    assert.equal((await fetch(`${baseUrl}/admin/service-areas/402`, { method: 'DELETE', headers: h1 })).status, 404);

    // 3. Tenant 1 and Tenant 2 see strictly their own PIX settings, profile, orders, and integrations
    const pix1 = await (await fetch(`${baseUrl}/admin/settings/pix`, { headers: h1 })).json();
    const pix2 = await (await fetch(`${baseUrl}/admin/settings/pix`, { headers: h2 })).json();
    assert.equal(pix1.settings.pix_key, 'pix-loja1@docie.com.br');
    assert.equal(pix2.settings.pix_key, 'pix-loja2@docie.com.br');

    const orders1 = await (await fetch(`${baseUrl}/admin/orders`, { headers: h1 })).json();
    const orders2 = await (await fetch(`${baseUrl}/admin/orders`, { headers: h2 })).json();
    assert.deepEqual(orders1.orders.map((o) => o.order_code), ['DOC-T10001']);
    assert.deepEqual(orders2.orders.map((o) => o.order_code), ['DOC-T20001']);

    // 4. Composite unique constraints: both tenants can create identical SKU, neighborhood, and coupon code
    const newStockT1 = await fetch(`${baseUrl}/admin/stock`, {
      method: 'POST',
      headers: h1,
      body: JSON.stringify({ name: 'Açúcar Loja 1', sku: 'SKU-IGUAL', unitCost: 5 }),
    });
    const newStockT2 = await fetch(`${baseUrl}/admin/stock`, {
      method: 'POST',
      headers: h2,
      body: JSON.stringify({ name: 'Açúcar Loja 2', sku: 'SKU-IGUAL', unitCost: 6 }),
    });
    assert.equal(newStockT1.status, 201);
    assert.equal(newStockT2.status, 201);

    // Same SKU inside the SAME tenant is rejected with 409
    const dupStockT1 = await fetch(`${baseUrl}/admin/stock`, {
      method: 'POST',
      headers: h1,
      body: JSON.stringify({ name: 'Açúcar Duplicado', sku: 'SKU-IGUAL', unitCost: 5 }),
    });
    assert.equal(dupStockT1.status, 409);

    const newAreaT1 = await fetch(`${baseUrl}/admin/service-areas`, {
      method: 'POST',
      headers: h1,
      body: JSON.stringify({ neighborhood: 'Jardim Unico', deliveryFee: 9 }),
    });
    const newAreaT2 = await fetch(`${baseUrl}/admin/service-areas`, {
      method: 'POST',
      headers: h2,
      body: JSON.stringify({ neighborhood: 'Jardim Unico', deliveryFee: 11 }),
    });
    assert.equal(newAreaT1.status, 201);
    assert.equal(newAreaT2.status, 201);

    const newCouponT1 = await fetch(`${baseUrl}/admin/coupons`, {
      method: 'POST',
      headers: h1,
      body: JSON.stringify({ code: 'NATAL10', discountValue: 10 }),
    });
    const newCouponT2 = await fetch(`${baseUrl}/admin/coupons`, {
      method: 'POST',
      headers: h2,
      body: JSON.stringify({ code: 'NATAL10', discountValue: 15 }),
    });
    assert.equal(newCouponT1.status, 201);
    assert.equal(newCouponT2.status, 201);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Multi-Tenant Regressions: blocks inactive/suspended login, isolates webhook merchant_id, and scopes channel last_error', async () => {
  const db = createMultiTenantMockDb();
  const app = createApp(db, {
    disableRequestLogs: true,
    config: {
      nodeEnv: 'test',
      isProduction: false,
      jwtSecret: TEST_SECRET,
      jwtTtlSeconds: 3600,
      corsOrigin: 'http://localhost:5173',
      defaultTenantId: 1,
      rateLimitLoginMax: 50,
    },
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}/api/v1`;

  try {
    // 1. Inactive membership in Loja 2 must fail with 403 and NEVER fall back to Tenant 1
    const inactiveRes = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'inativo@docie.com.br', password: 'SenhaForte123!' }),
    });
    assert.equal(inactiveRes.status, 403);
    assert.equal((await inactiveRes.json()).code, 'TENANT_ACCESS_DENIED');

    // 2. Suspended tenant (Loja 3 active=false) must fail with 403 and NEVER fall back to Tenant 1
    const suspendedRes = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'suspensa@docie.com.br', password: 'SenhaForte123!' }),
    });
    assert.equal(suspendedRes.status, 403);
    assert.equal((await suspendedRes.json()).code, 'TENANT_ACCESS_DENIED');

    // 3. Unknown merchantId on webhook does NOT fall back to Tenant 1 integration
    const webhookRes = await fetch(`${baseUrl}/webhooks/ifood`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ merchantId: 'merchant-inexistente', id: 'evt-x' }),
    });
    assert.equal(webhookRes.status, 202);
    const webhookBody = await webhookRes.json();
    assert.equal(webhookBody.accepted, false);

    // 4. Error during channel propagation updates last_error ONLY for that tenant's integration
    db.state.channel_integrations[1].sandbox_mode = false;
    db.state.channel_integrations[1].credentials_json = { clientId: 'id-2', clientSecret: 'sec-2' };
    const failingFetcher = async () => {
      throw new Error('iFood API timeout Loja 2');
    };
    const propResult = await propagateOrderStatusToChannel(
      db,
      { id: 602, tenant_id: 2, source_channel: 'IFOOD', external_order_id: 'ext-602' },
      'CONFIRMADO',
      failingFetcher,
      2
    );
    assert.match(propResult.error || '', /timeout Loja 2/);
    assert.equal(db.state.channel_integrations[0].last_error ?? null, null);
    assert.match(db.state.channel_integrations[1].last_error || '', /timeout Loja 2/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
