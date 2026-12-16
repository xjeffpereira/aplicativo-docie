import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';

import { createApp } from '../src/app.js';
import { signToken } from '../src/services/authService.js';
import {
  canTransitionOrderStatus,
  computeOrderRequestFingerprint,
  getAllowedNextStatuses,
  normalizeFulfillmentType,
  normalizeIdempotencyKey,
  quoteOrder,
} from '../src/services/orderService.js';
import { mulQuantity } from '../src/utils/decimal.js';

const TEST_SECRET = 'orders-flow-unit-test-secret-32-plus-chars!';

test('Order state machine enforces valid transitions for DELIVERY and PICKUP', () => {
  assert.deepEqual(getAllowedNextStatuses('PENDENTE', 'DELIVERY'), ['CONFIRMADO', 'CANCELADO']);
  assert.deepEqual(getAllowedNextStatuses('CONFIRMADO', 'DELIVERY'), ['EM_PREPARO', 'CANCELADO']);
  assert.deepEqual(getAllowedNextStatuses('EM_PREPARO', 'DELIVERY'), ['SAIU_ENTREGA', 'CANCELADO']);
  assert.deepEqual(getAllowedNextStatuses('EM_PREPARO', 'PICKUP'), ['ENTREGUE', 'CANCELADO']);
  assert.deepEqual(getAllowedNextStatuses('SAIU_ENTREGA', 'DELIVERY'), ['ENTREGUE', 'CANCELADO']);
  assert.deepEqual(getAllowedNextStatuses('ENTREGUE', 'DELIVERY'), []);
  assert.deepEqual(getAllowedNextStatuses('CANCELADO', 'DELIVERY'), []);

  assert.equal(canTransitionOrderStatus('PENDENTE', 'ENTREGUE', 'DELIVERY'), false);
  assert.equal(canTransitionOrderStatus('EM_PREPARO', 'SAIU_ENTREGA', 'PICKUP'), false);
  assert.equal(canTransitionOrderStatus('EM_PREPARO', 'ENTREGUE', 'PICKUP'), true);
  assert.equal(canTransitionOrderStatus('ENTREGUE', 'CANCELADO', 'DELIVERY'), false);
});

test('Order request fingerprint is deterministic regardless of item/option ordering and idempotency key validates characters', () => {
  const fpA = computeOrderRequestFingerprint(
    {
      customerName: 'Ana Clara ',
      customerPhone: '(11) 99999-1234',
      fulfillmentType: 'delivery',
      serviceAreaId: 3,
      addressStreet: 'Rua das Flores',
      addressNumber: '120',
      paymentMethod: 'pix',
      couponCode: 'docie10',
      items: [
        { menuItemId: 2, quantity: 1, selectedOptionIds: [8, 4], notes: 'Sem granulado ' },
        { menuItemId: 1, quantity: 2, selectedOptionIds: [2] },
      ],
    },
    5
  );

  const fpB = computeOrderRequestFingerprint(
    {
      customerName: 'ana clara',
      customerPhone: '11999991234',
      fulfillmentType: 'DELIVERY',
      serviceAreaId: 3,
      addressStreet: 'rua das flores',
      addressNumber: '120',
      paymentMethod: 'PIX',
      couponCode: 'DOCIE10',
      items: [
        { menuItemId: 1, quantity: 2, selectedOptionIds: [2] },
        { menuItemId: 2, quantity: 1, selectedOptionIds: [4, 8], notes: 'Sem granulado' },
      ],
    },
    5
  );

  assert.equal(fpA, fpB);

  const fpDifferent = computeOrderRequestFingerprint(
    {
      customerName: 'Ana Clara',
      customerPhone: '11999991234',
      fulfillmentType: 'PICKUP',
      paymentMethod: 'PIX',
      items: [{ menuItemId: 1, quantity: 2 }],
    },
    5
  );
  assert.notEqual(fpA, fpDifferent);

  assert.equal(normalizeIdempotencyKey('  key-01_ABC:2  '), 'key-01_ABC:2');
  assert.equal(normalizeIdempotencyKey('   '), null);
  assert.throws(
    () => normalizeIdempotencyKey('invalid key with spaces'),
    (err) => err.status === 400 && err.code === 'VALIDATION_ERROR'
  );
  assert.throws(
    () => normalizeFulfillmentType('DRONE'),
    (err) => err.status === 400 && err.code === 'VALIDATION_ERROR'
  );
});

test('quoteOrder enforces required/min/max option groups, computes backend price, and ignores forged client amounts', async () => {
  const mockDb = {
    async query(sql, params = []) {
      const q = sql.replace(/\s+/g, ' ').trim();
      if (q.includes('FROM menu_items WHERE id = ANY($1::int[])')) {
        return {
          rows: [
            {
              id: 10,
              name: 'Bolo Vulcão',
              sale_price: '85.00',
              available: true,
              tenant_id: 1,
            },
          ],
        };
      }
      if (q.includes('FROM menu_option_groups')) {
        return {
          rows: [
            {
              id: 100,
              menu_item_id: 10,
              name: 'Tamanho',
              required: true,
              min_select: 1,
              max_select: 1,
              sort_order: 0,
              active: true,
            },
            {
              id: 101,
              menu_item_id: 10,
              name: 'Extras',
              required: false,
              min_select: 0,
              max_select: 2,
              sort_order: 1,
              active: true,
            },
          ],
        };
      }
      if (q.includes('FROM menu_option_items')) {
        return {
          rows: [
            { id: 1001, option_group_id: 100, name: 'Festa 1.5kg', price_delta: '25.00', available: true, sort_order: 0 },
            { id: 1002, option_group_id: 101, name: 'Morango', price_delta: '8.50', available: true, sort_order: 0 },
            { id: 1003, option_group_id: 101, name: 'Brigadeiro extra', price_delta: '6.00', available: true, sort_order: 1 },
            { id: 1004, option_group_id: 101, name: 'Castanha', price_delta: '7.00', available: true, sort_order: 2 },
          ],
        };
      }
      if (q.includes('FROM service_areas WHERE id = $1')) {
        return {
          rows: [
            {
              id: 1,
              neighborhood: 'Centro',
              delivery_fee: '12.00',
              free_shipping_min_order: null,
              estimated_minutes: 30,
              active: true,
            },
          ],
        };
      }
      return { rows: [] };
    },
  };

  // Missing required group rejects with 400
  await assert.rejects(
    () =>
      quoteOrder(mockDb, {
        items: [{ menuItemId: 10, quantity: 1, selectedOptionIds: [] }],
        fulfillmentType: 'PICKUP',
        tenantId: 1,
      }),
    (err) => err.status === 400 && err.code === 'VALIDATION_ERROR'
  );

  // Exceeding max_select rejects with 400
  await assert.rejects(
    () =>
      quoteOrder(mockDb, {
        items: [{ menuItemId: 10, quantity: 1, selectedOptionIds: [1001, 1002, 1003, 1004] }],
        fulfillmentType: 'PICKUP',
        tenantId: 1,
      }),
    (err) => err.status === 400 && err.code === 'VALIDATION_ERROR'
  );

  // Forged price/total in payload is ignored; PICKUP has deliveryFee = 0
  const quote = await quoteOrder(mockDb, {
    items: [
      {
        menuItemId: 10,
        quantity: 2,
        selectedOptionIds: [1001, 1002],
        notes: 'Sem velas',
        unitPrice: 0.01,
        lineTotal: 0.02,
      },
    ],
    fulfillmentType: 'PICKUP',
    serviceAreaId: 1,
    total: 1,
    tenantId: 1,
  });

  // 85.00 + 25.00 + 8.50 = 118.50 per unit; * 2 = 237.00
  assert.equal(quote.fulfillmentType, 'PICKUP');
  assert.equal(quote.deliveryFee, 0);
  assert.equal(quote.subtotal, 237);
  assert.equal(quote.total, 237);
  assert.equal(quote.items[0].baseUnitPrice, 85);
  assert.equal(quote.items[0].optionsTotal, 33.5);
  assert.equal(quote.items[0].unitPrice, 118.5);
  assert.equal(quote.items[0].optionsSnapshot.length, 2);
  assert.equal(quote.items[0].notes, 'Sem velas');

  // HTTP validation rejects bad Idempotency-Key and missing address for DELIVERY
  const app = createApp(mockDb, {
    config: {
      jwtSecret: TEST_SECRET,
      jwtTtlSeconds: 3600,
      isProduction: false,
      defaultTenantId: 1,
    },
    disableLocalUploads: true,
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;

  try {
    const missingAddrRes = await fetch(`${baseUrl}/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customerName: 'Teste Delivery',
        customerPhone: '11999998888',
        fulfillmentType: 'DELIVERY',
        items: [{ menuItemId: 10, quantity: 1 }],
      }),
    });
    assert.equal(missingAddrRes.status, 400);
    assert.equal((await missingAddrRes.json()).code, 'VALIDATION_ERROR');

    const badIdemRes = await fetch(`${baseUrl}/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'bad key with spaces!',
      },
      body: JSON.stringify({
        customerName: 'Teste Pickup',
        customerPhone: '11999998888',
        fulfillmentType: 'PICKUP',
        items: [{ menuItemId: 10, quantity: 1 }],
      }),
    });
    assert.equal(badIdemRes.status, 400);
    assert.equal((await badIdemRes.json()).code, 'VALIDATION_ERROR');

    // GET /admin/orders rejects invalid status query filters
    const opToken = signToken(
      { sub: 1, name: 'Operador', role: 'OPERATOR', tenantId: 1 },
      3600,
      TEST_SECRET
    );
    const invalidStatusFilter = await fetch(`${baseUrl}/admin/orders?status=INVALIDO`, {
      headers: { Authorization: `Bearer ${opToken}` },
    });
    assert.equal(invalidStatusFilter.status, 400);
    assert.equal((await invalidStatusFilter.json()).code, 'VALIDATION_ERROR');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  // Exact BigInt quantity multiplication avoids float drift (e.g. 0.1 * 3 = 0.3, not 0.30000000000000004)
  assert.equal(mulQuantity(0.1, 3, 3), 0.3);
  assert.equal(mulQuantity('0.1255', -2, 3), -0.251);
});
