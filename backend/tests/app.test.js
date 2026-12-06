import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createApp } from '../src/app.js';
import { shouldUseSsl } from '../src/db/pool.js';
import { createWebHandler } from '../src/neonFunction.js';
import { hashPassword, signToken, verifyPassword, verifyToken } from '../src/services/authService.js';
import { validateAndCalculateCoupon } from '../src/services/couponService.js';
import {
  computeCrc16,
  generatePixCharge,
  generatePixPayload,
  normalizePixKey,
} from '../src/services/pixService.js';
import {
  lookupNetworkPrice,
  parsePriceFromHtml,
  searchMarketplacesByPrompt,
} from '../src/services/priceSearchService.js';
import { calculateSuggestedPrice } from '../src/services/pricingSuggestionService.js';

/**
 * Lightweight in-memory PostgreSQL query double so automated tests run
 * reliably even without a live PostgreSQL instance in isolated CI/sandbox.
 */
function createMockDb() {
  const state = {
    users: [
      {
        id: 1,
        name: 'Admin Teste',
        email: 'admin@docie.com.br',
        password_hash: hashPassword('admin123'),
        role: 'ADMIN',
      },
    ],
    stock_items: [
      {
        id: 1,
        name: 'Chocolate Meio Amargo 50%',
        sku: 'CHOC-50',
        category: 'Chocolates',
        unit: 'kg',
        quantity: 10,
        min_quantity: 2,
        unit_cost: 50,
        reference_cost: 55,
        network_search_query: 'chocolate meio amargo 1kg',
        network_source_url: null,
        auto_search_enabled: true,
        is_promotion_found: false,
        promotion_discount_pct: 0,
      },
    ],
    menu_items: [
      {
        id: 1,
        name: 'Caixa 6 Brigadeiros Belga',
        category: 'Brigadeiros',
        description: 'Feitos com chocolate 50%',
        sale_price: 30,
        target_margin_pct: 60,
        available: true,
        featured: true,
      },
    ],
    menu_item_ingredients: [
      { id: 1, menu_item_id: 1, stock_item_id: 1, quantity_required: 0.2 },
    ],
    service_areas: [
      {
        id: 1,
        neighborhood: 'Centro',
        city: 'São Paulo',
        delivery_fee: 8,
        free_shipping_min_order: 80,
        estimated_minutes: 30,
        active: true,
      },
    ],
    coupons: [
      {
        id: 1,
        code: 'DOCIE10',
        description: '10% off',
        discount_type: 'PERCENT',
        discount_value: 10,
        min_order_value: 25,
        max_discount_value: 15,
        max_uses: 10,
        used_count: 0,
        expires_at: null,
        active: true,
      },
      {
        id: 2,
        code: 'EXPIRADO',
        description: 'Expirado',
        discount_type: 'FIXED',
        discount_value: 20,
        min_order_value: 0,
        max_discount_value: null,
        max_uses: null,
        used_count: 0,
        expires_at: '2020-01-01T00:00:00.000Z',
        active: true,
      },
    ],
    orders: [],
    order_items: [],
    stock_movements: [],
    stock_price_quotes: [],
    price_suggestions: [],
    uploaded_images: [],
  };

  async function query(sql, params = []) {
    const normalized = sql.replace(/\s+/g, ' ').trim();

    if (normalized === 'SELECT 1') return { rows: [{ '?column?': 1 }] };

    if (normalized.startsWith('SELECT id, name, email, password_hash, role FROM users')) {
      const email = String(params[0]).toLowerCase();
      return { rows: state.users.filter((u) => u.email.toLowerCase() === email) };
    }

    if (normalized.includes('FROM coupons WHERE UPPER(code) = $1')) {
      const code = String(params[0]).toUpperCase();
      return { rows: state.coupons.filter((c) => c.code.toUpperCase() === code) };
    }

    if (normalized.includes('FROM menu_items WHERE id = ANY($1::int[])')) {
      const ids = params[0];
      return { rows: state.menu_items.filter((m) => ids.includes(m.id)) };
    }

    if (normalized.includes('FROM service_areas WHERE id = $1')) {
      return { rows: state.service_areas.filter((a) => a.id === Number(params[0])) };
    }

    if (normalized.includes('FROM service_areas WHERE active = TRUE')) {
      return { rows: state.service_areas.filter((a) => a.active) };
    }

    if (normalized.includes('FROM menu_items') && !normalized.includes('JOIN')) {
      return { rows: state.menu_items };
    }

    if (normalized.includes('FROM stock_items WHERE id = $1')) {
      return { rows: state.stock_items.filter((s) => s.id === Number(params[0])) };
    }

    if (normalized.includes('INSERT INTO stock_price_quotes')) {
      const quote = {
        id: state.stock_price_quotes.length + 1,
        stock_item_id: params[0],
        provider: params[1],
        query_used: params[2],
        found_title: params[3],
        found_price: params[4],
        original_price: params[5],
        is_promotion: params[6],
        discount_pct: params[7],
        source_url: params[8],
        applied_to_cost: params[9],
        checked_at: new Date().toISOString(),
      };
      state.stock_price_quotes.push(quote);
      return { rows: [quote] };
    }

    if (normalized.startsWith('UPDATE stock_items SET last_network_price')) {
      const id = params[9];
      const item = state.stock_items.find((s) => s.id === id);
      item.last_network_price = params[0];
      item.last_network_original_price = params[1];
      item.is_promotion_found = params[2];
      item.promotion_discount_pct = params[3];
      item.last_network_source = params[4];
      item.last_network_title = params[5];
      item.last_network_link = params[6];
      item.unit_cost = params[7];
      return { rows: [item] };
    }

    if (normalized.includes('FROM menu_items mi JOIN menu_item_ingredients mii')) {
      const stockId = params[0];
      const rows = state.menu_item_ingredients
        .filter((mii) => mii.stock_item_id === stockId)
        .map((mii) => ({
          ...state.menu_items.find((m) => m.id === mii.menu_item_id),
          quantity_required: mii.quantity_required,
        }));
      return { rows };
    }

    if (normalized.includes('FROM menu_item_ingredients mii JOIN stock_items si')) {
      const menuId = params[0];
      const rows = state.menu_item_ingredients
        .filter((mii) => mii.menu_item_id === menuId)
        .map((mii) => {
          const s = state.stock_items.find((st) => st.id === mii.stock_item_id);
          return { quantity_required: mii.quantity_required, unit_cost: s.unit_cost };
        });
      return { rows };
    }

    if (normalized.startsWith('UPDATE price_suggestions SET status = \'DISMISSED\'')) {
      state.price_suggestions.forEach((ps) => {
        if (ps.menu_item_id === params[0] && ps.status === 'PENDING') {
          ps.status = 'DISMISSED';
        }
      });
      return { rows: [] };
    }

    if (normalized.startsWith('INSERT INTO price_suggestions')) {
      const row = {
        id: state.price_suggestions.length + 1,
        menu_item_id: params[0],
        trigger_stock_item_id: params[1],
        previous_cost: params[2],
        new_cost: params[3],
        current_sale_price: params[4],
        suggested_sale_price: params[5],
        price_diff: params[6],
        price_diff_pct: params[7],
        suggestion_type: params[8],
        reason: params[9],
        status: 'PENDING',
      };
      state.price_suggestions.push(row);
      return { rows: [row] };
    }

    if (normalized.startsWith('INSERT INTO uploaded_images')) {
      const [filename, mime_type, data] = params;
      const existing = state.uploaded_images.find((u) => u.filename === filename);
      if (existing) {
        existing.mime_type = mime_type;
        existing.data = data;
      } else {
        state.uploaded_images.push({ filename, mime_type, data });
      }
      return { rows: [] };
    }

    if (normalized.startsWith('SELECT mime_type, data FROM uploaded_images WHERE filename = $1')) {
      return { rows: state.uploaded_images.filter((u) => u.filename === params[0]) };
    }

    if (normalized.startsWith('BEGIN') || normalized.startsWith('COMMIT') || normalized.startsWith('ROLLBACK')) {
      return { rows: [] };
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

test('Auth: password hash and JWT token roundtrip', () => {
  const hash = hashPassword('minha-senha-segura');
  assert.equal(verifyPassword('minha-senha-segura', hash), true);
  assert.equal(verifyPassword('senha-errada', hash), false);

  const token = signToken({ sub: 1, role: 'ADMIN' });
  const payload = verifyToken(token);
  assert.equal(payload.sub, 1);
  assert.equal(payload.role, 'ADMIN');
  assert.equal(verifyToken(`${token}tampered`), null);
});

test('Pricing: suggested price preserves target profit margin', () => {
  // Cost = R$ 10, target margin = 60% => price = 10 / (1 - 0.6) = R$ 25.00
  assert.equal(calculateSuggestedPrice(10, 60), 25);
  assert.equal(calculateSuggestedPrice(0, 60), 0);
});

test('Network HTML parser extracts JSON-LD and BRL prices accurately', () => {
  const htmlLd = `
    <html><head><title>Loja</title>
    <script type="application/ld+json">
      {"@type": "Product", "name": "Chocolate Belga 1kg", "offers": {"price": "39.90", "highPrice": "54.90"}}
    </script>
    </head></html>
  `;
  const parsed = parsePriceFromHtml(htmlLd);
  assert.equal(parsed.title, 'Chocolate Belga 1kg');
  assert.equal(parsed.price, 39.9);
  assert.equal(parsed.originalPrice, 54.9);

  const htmlBrl = `<html><head><title>Oferta</title></head><body>De R$ 60,00 por R$ 42,50</body></html>`;
  const parsedBrl = parsePriceFromHtml(htmlBrl);
  assert.equal(parsedBrl.price, 42.5);
  assert.equal(parsedBrl.originalPrice, 60);
});

test('Network price lookup detects Mercado Livre promotion', async () => {
  const mockFetcher = async () => ({
    ok: true,
    status: 200,
    async json() {
      return {
        results: [
          {
            title: 'Chocolate Meio Amargo 1kg Promoção',
            price: 38.5,
            original_price: 52.0,
            permalink: 'https://mercadolivre.com.br/item-1',
          },
        ],
      };
    },
  });

  const quote = await lookupNetworkPrice(
    {
      name: 'Chocolate 50%',
      network_search_query: 'chocolate meio amargo 1kg',
      network_marketplaces: 'mercadolivre',
      unit_cost: 48.9,
    },
    mockFetcher
  );

  assert.equal(quote.provider, 'Mercado Livre');
  assert.equal(quote.foundPrice, 38.5);
  assert.equal(quote.originalPrice, 52);
  assert.equal(quote.isPromotion, true);
  assert.ok(quote.discountPct > 25);
});

test('Multi-marketplace prompt search compares Mercado Livre, Shopee, and Amazon', async () => {
  const mockFetcher = async (url) => {
    if (url.includes('mercadolibre.com')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            results: [
              { title: 'Chocolate 1kg ML', price: 46.9, original_price: 54.0, permalink: 'https://ml/1' },
            ],
          };
        },
      };
    }
    if (url.includes('shopee.com.br')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            items: [
              {
                item_basic: {
                  name: 'Chocolate 1kg Shopee Promo',
                  price: 3990000,
                  price_before_discount: 4990000,
                  shopid: 123,
                  itemid: 456,
                },
              },
            ],
          };
        },
      };
    }
    if (url.includes('amazon.com.br')) {
      return {
        ok: true,
        status: 200,
        async text() {
          return `
            <div>
              <h2><span>Chocolate Meio Amargo 1kg Amazon</span></h2>
              <a href="/dp/B0TEST1234">link</a>
              <span class="a-price-whole">44</span><span class="a-price-fraction">50</span>
              <span class="a-text-price">R$ 52,00</span>
            </div>
          `;
        },
      };
    }
    return { ok: false, status: 404, async text() { return ''; } };
  };

  const outcome = await searchMarketplacesByPrompt(
    {
      prompt: 'chocolate meio amargo 1kg',
      marketplaces: ['mercadolivre', 'shopee', 'amazon'],
      unitCost: 50,
    },
    mockFetcher
  );

  assert.equal(outcome.results.length, 3);
  assert.equal(outcome.results.every((r) => r.success), true);
  assert.equal(outcome.bestQuote.provider, 'Shopee');
  assert.equal(outcome.bestQuote.foundPrice, 39.9);
  assert.equal(outcome.bestQuote.isPromotion, true);

  const amazonRes = outcome.results.find((r) => r.marketplace === 'amazon');
  assert.equal(amazonRes.foundPrice, 44.5);
  assert.equal(amazonRes.originalPrice, 52);
});

test('Coupons: validates active, min order, and expired coupons', async () => {
  const db = createMockDb();

  const tooLow = await validateAndCalculateCoupon(db, 'docie10', 20);
  assert.equal(tooLow.valid, false);
  assert.match(tooLow.error, /Pedido mínimo/);

  const valid = await validateAndCalculateCoupon(db, 'DOCIE10', 100);
  assert.equal(valid.valid, true);
  assert.equal(valid.discountAmount, 10);

  const capped = await validateAndCalculateCoupon(db, 'DOCIE10', 200);
  assert.equal(capped.valid, true);
  assert.equal(capped.discountAmount, 15); // capped at max_discount_value

  const expired = await validateAndCalculateCoupon(db, 'EXPIRADO', 100);
  assert.equal(expired.valid, false);
  assert.match(expired.error, /expirou/);
});

test('HTTP API: quotes cart with neighborhood shipping + coupon, protects admin routes, and generates price suggestion from network promo', async () => {
  const db = createMockDb();
  const mockFetcher = async () => ({
    ok: true,
    status: 200,
    async json() {
      return {
        results: [
          {
            title: 'Chocolate 50% Oferta Relâmpago',
            price: 35.0,
            original_price: 50.0,
            permalink: 'https://mercadolivre.com.br/choc-promo',
          },
        ],
      };
    },
  });

  const app = createApp(db, { fetcher: mockFetcher });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}/api`;

  try {
    // 1. Quote order: 2x R$ 30 = 60 + frete Centro R$ 8 - cupom DOCIE10 (10% = R$ 6) = R$ 62
    const quoteRes = await fetch(`${baseUrl}/orders/quote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: [{ menuItemId: 1, quantity: 2 }],
        serviceAreaId: 1,
        couponCode: 'DOCIE10',
      }),
    });
    assert.equal(quoteRes.status, 200);
    const quoteBody = await quoteRes.json();
    assert.equal(quoteBody.subtotal, 60);
    assert.equal(quoteBody.deliveryFee, 8);
    assert.equal(quoteBody.discountAmount, 6);
    assert.equal(quoteBody.total, 62);

    // 2. Quote order reaching free shipping (>= R$ 80): 3x R$ 30 = 90 + frete 0 - 9 = 81
    const freeShipRes = await fetch(`${baseUrl}/orders/quote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: [{ menuItemId: 1, quantity: 3 }],
        serviceAreaId: 1,
        couponCode: 'DOCIE10',
      }),
    });
    const freeShipBody = await freeShipRes.json();
    assert.equal(freeShipBody.deliveryFee, 0);
    assert.equal(freeShipBody.freeShippingApplied, true);
    assert.equal(freeShipBody.total, 81);

    // 3. Admin route rejects unauthenticated access
    const unauthRes = await fetch(`${baseUrl}/admin/stock`);
    assert.equal(unauthRes.status, 401);

    // 4. Admin login succeeds and network price check triggers suggestion
    const loginRes = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@docie.com.br', password: 'admin123' }),
    });
    assert.equal(loginRes.status, 200);
    const { token } = await loginRes.json();

    const checkRes = await fetch(`${baseUrl}/admin/stock/1/check-price`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ applyToCost: true }),
    });
    assert.equal(checkRes.status, 200);
    const checkBody = await checkRes.json();
    assert.equal(checkBody.quote.is_promotion, true);
    assert.equal(checkBody.stockItem.unit_cost, 35);
    assert.equal(checkBody.suggestions.length, 1);
    assert.equal(checkBody.suggestions[0].suggestion_type, 'PROMO_OPPORTUNITY');
    // New recipe cost = 0.2 * 35 = R$ 7,00; with 60% margin => suggested price = 7 / 0.4 = R$ 17.50
    assert.equal(checkBody.suggestions[0].suggested_sale_price, 17.5);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('HTTP API: uploads menu image and serves it via /api/uploads', async () => {
  const db = createMockDb();
  const tmpUploadsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'docie-uploads-'));
  const app = createApp(db, { uploadsDir: tmpUploadsDir });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}/api`;

  try {
    const loginRes = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@docie.com.br', password: 'admin123' }),
    });
    const { token } = await loginRes.json();

    // 1x1 transparent PNG
    const tinyPng =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

    const uploadRes = await fetch(`${baseUrl}/admin/uploads/image`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ dataUrl: tinyPng }),
    });
    assert.equal(uploadRes.status, 201);
    const { url } = await uploadRes.json();
    assert.match(url, /^\/api\/uploads\/menu-[a-f0-9]+\.png$/);

    const fileRes = await fetch(`http://127.0.0.1:${port}${url}`);
    assert.equal(fileRes.status, 200);
    assert.match(fileRes.headers.get('content-type') || '', /image\/png/);

    // Simulate ephemeral disk loss (e.g. Render free instance restart) and verify PostgreSQL fallback
    const filename = path.basename(url);
    await fs.rm(path.join(tmpUploadsDir, filename), { force: true });
    const dbFallbackRes = await fetch(`http://127.0.0.1:${port}${url}`);
    assert.equal(dbFallbackRes.status, 200);
    assert.match(dbFallbackRes.headers.get('content-type') || '', /image\/png/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tmpUploadsDir, { recursive: true, force: true });
  }
});

test('PostgreSQL SSL auto-detection handles local, cloud, and override flags', () => {
  assert.equal(shouldUseSsl('postgresql://docie:docie123@localhost:5432/docie_db', undefined), false);
  assert.equal(shouldUseSsl('postgresql://docie:docie123@127.0.0.1:5432/docie_db', undefined), false);
  assert.equal(shouldUseSsl('postgresql://docie:docie123@postgres:5432/docie_db', undefined), false);
  assert.equal(shouldUseSsl('postgresql://user:pass@ep-cool-host.us-east-2.aws.neon.tech/neondb', undefined), true);
  assert.equal(shouldUseSsl('postgresql://docie:docie123@localhost:5432/docie_db?sslmode=require', undefined), true);
  assert.equal(shouldUseSsl('postgresql://user:pass@ep-cool-host.aws.neon.tech/neondb', 'false'), false);
  assert.equal(shouldUseSsl('postgresql://docie:docie123@localhost:5432/docie_db', 'true'), true);
});

test('PIX BR Code generator builds valid EMV payload, CRC16, and QR Code PNG', async () => {
  assert.equal(normalizePixKey('(11) 98765-4321', 'TELEFONE'), '+5511987654321');
  assert.equal(normalizePixKey('123.456.789-00', 'CPF'), '12345678900');

  const payload = generatePixPayload({
    pixKey: 'pix@docie.com.br',
    keyType: 'EMAIL',
    merchantName: 'Dociê Confeitaria',
    merchantCity: 'São Paulo',
    amount: 62.5,
    txid: 'DOC-A1B2C3',
    description: 'Pedido DOC-A1B2C3',
  });

  assert.ok(payload.startsWith('000201'));
  assert.ok(payload.includes('br.gov.bcb.pix'));
  assert.ok(payload.includes('5303986'));
  assert.ok(payload.includes('540562.50'));
  assert.ok(payload.includes('DOCA1B2C3'));

  const payloadWithoutCrc = payload.slice(0, -4);
  const crc = payload.slice(-4);
  assert.equal(crc, computeCrc16(payloadWithoutCrc));

  const charge = await generatePixCharge({
    pixKey: 'pix@docie.com.br',
    keyType: 'EMAIL',
    merchantName: 'Dociê Confeitaria',
    merchantCity: 'São Paulo',
    amount: 62.5,
    txid: 'DOC-A1B2C3',
  });
  assert.ok(charge.qrCodeDataUrl.startsWith('data:image/png;base64,'));
});

test('Neon Function Web handler translates Express routes, CORS, auth, and binary uploads', async () => {
  const db = createMockDb();
  const tmpUploadsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'docie-web-uploads-'));
  const app = createApp(db, {
    uploadsDir: tmpUploadsDir,
    corsOrigin: 'https://docie-1b382.web.app',
  });
  const handler = createWebHandler(app);

  try {
    const healthRes = await handler(new Request('https://example.neon.tech/api/health'));
    assert.equal(healthRes.status, 200);
    assert.deepEqual(await healthRes.json(), { ok: true, database: 'connected' });

    const preflightRes = await handler(
      new Request('https://example.neon.tech/api/menu', {
        method: 'OPTIONS',
        headers: {
          Origin: 'https://docie-1b382.web.app',
          'Access-Control-Request-Method': 'GET',
        },
      })
    );
    assert.equal(preflightRes.status, 204);
    assert.equal(
      preflightRes.headers.get('access-control-allow-origin'),
      'https://docie-1b382.web.app'
    );

    const loginRes = await handler(
      new Request('https://example.neon.tech/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin@docie.com.br', password: 'admin123' }),
      })
    );
    assert.equal(loginRes.status, 200);
    const { token } = await loginRes.json();
    assert.ok(token);

    const tinyPng =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
    const uploadRes = await handler(
      new Request('https://example.neon.tech/api/admin/uploads/image', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ dataUrl: tinyPng }),
      })
    );
    assert.equal(uploadRes.status, 201);
    const { url } = await uploadRes.json();

    const imgRes = await handler(new Request(`https://example.neon.tech${url}`));
    assert.equal(imgRes.status, 200);
    assert.match(imgRes.headers.get('content-type') || '', /image\/png/);
  } finally {
    await fs.rm(tmpUploadsDir, { recursive: true, force: true });
  }
});
