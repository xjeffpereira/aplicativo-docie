import assert from 'node:assert/strict';
import test from 'node:test';

import {
  addMoney,
  addQuantity,
  applyPercentDecimal,
  calculateMarginPctDecimal,
  calculatePercentDiffDecimal,
  calculateSuggestedPriceDecimal,
  mulMoneyByQty,
  parseDecimalScaled,
  roundMoney,
  subMoney,
  sumRecipeCost,
} from '../src/utils/decimal.js';
import {
  enrichMenuItemsWithCosts,
  slugifyCategory,
  validateAndNormalizeOptionGroups,
} from '../src/services/catalogService.js';
import {
  createStockItem,
  normalizeStockUnit,
  recordStockMovement,
} from '../src/services/stockService.js';

test('Decimal arithmetic avoids IEEE-754 float drift on money and recipes', () => {
  assert.equal(addMoney('0.1', '0.2'), 0.3);
  assert.equal(addMoney(19.99, 0.01), 20);
  assert.equal(subMoney(10.0, 0.3), 9.7);
  assert.equal(roundMoney('12.345'), 12.35);
  assert.equal(roundMoney('12,344'), 12.34);

  // 0.3333 * 15.00 = 4.9995 -> half-up = 5.00
  assert.equal(mulMoneyByQty('15.00', '0.3333'), 5);
  assert.equal(addQuantity('1.125', '2.375', 3), 3.5);

  const recipeCost = sumRecipeCost([
    { quantity_required: '0.2000', unit_cost: '50.00' }, // 10.00
    { quantity_required: '0.1500', unit_cost: '12.30' }, // 1.845
    { quantity_required: '0.0500', unit_cost: '33.10' }, // 1.655 -> total = 13.50
  ]);
  assert.equal(recipeCost, 13.5);

  assert.equal(calculateSuggestedPriceDecimal(10, 60), 25);
  assert.equal(calculateSuggestedPriceDecimal(13.5, 60), 33.75);
  assert.equal(calculateMarginPctDecimal(25, 10), 60);
  assert.equal(calculatePercentDiffDecimal(5, 25), 20);
  assert.equal(applyPercentDecimal(99.9, 15), 14.99);
  assert.equal(parseDecimalScaled('12,34', 2), 1234n);
  assert.throws(() => parseDecimalScaled('99999999999.00', 2), (err) => err.status === 400);
});

test('Stock validations reject invalid units, negative initial quantity, and unreasoned LOSS/ADJUSTMENT', async () => {
  const dummyDb = {
    async query() {
      return { rows: [] };
    },
    async connect() {
      return { query: async () => ({ rows: [] }), release() {} };
    },
  };

  assert.equal(normalizeStockUnit('KG'), 'kg');
  assert.equal(normalizeStockUnit('l'), 'L');
  assert.throws(() => normalizeStockUnit('balde'), (err) => err.status === 400);

  await assert.rejects(
    () => createStockItem(dummyDb, { name: 'Açúcar', unit: 'kg', quantity: -1 }, { name: 'Admin' }, 1),
    (err) => err.status === 400
  );

  await assert.rejects(
    () => recordStockMovement(dummyDb, 1, { movementType: 'LOSS', quantity: 2, reason: '' }, { name: 'Admin' }, 1),
    (err) => err.status === 400
  );

  await assert.rejects(
    () => recordStockMovement(dummyDb, 1, { movementType: 'ADJUSTMENT', quantity: 1, reason: 'ok' }, { name: 'Admin' }, 1),
    (err) => err.status === 400
  );

  await assert.rejects(
    () => recordStockMovement(dummyDb, 1, { movementType: 'INVALID', quantity: 1 }, { name: 'Admin' }, 1),
    (err) => err.status === 400
  );

  await assert.rejects(
    () =>
      recordStockMovement(
        dummyDb,
        1,
        { movementType: 'IN', quantity: 1, origin: 'ORDER' },
        { name: 'Admin' },
        1
      ),
    (err) => err.status === 400
  );

  let recordedInitType = null;
  const captureDb = {
    async query() {
      return { rows: [] };
    },
    async connect() {
      return {
        async query(sql, params) {
          if (sql.includes('INSERT INTO stock_items')) return { rows: [{ id: 99, unit_cost: 10 }] };
          if (sql.includes('INSERT INTO stock_movements')) {
            recordedInitType = params[1];
            return { rows: [] };
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  };
  await createStockItem(
    captureDb,
    { name: 'Saldo Negativo Permitido', unit: 'kg', quantity: -2, allowNegativeStock: true },
    { name: 'Admin' },
    1
  );
  assert.equal(recordedInitType, 'ADJUSTMENT');
});

test('Catalog helpers slugify categories, validate option groups, and enrich recipe costs', () => {
  assert.equal(slugifyCategory('Pães & Folhados Especiais'), 'paes-folhados-especiais');

  assert.throws(
    () =>
      validateAndNormalizeOptionGroups([
        { name: 'Recheio', minSelect: 3, maxSelect: 1, items: [{ name: 'Ninho', priceDelta: 2 }] },
      ]),
    (err) => err.status === 400
  );

  assert.throws(
    () =>
      validateAndNormalizeOptionGroups([
        { name: 'Recheio', minSelect: 0, maxSelect: 1, items: [{ name: 'Ninho', priceDelta: -5 }] },
      ]),
    (err) => err.status === 400
  );

  const normalized = validateAndNormalizeOptionGroups([
    {
      name: 'Cobertura',
      required: true,
      minSelect: 1,
      maxSelect: 2,
      items: [
        { name: 'Chocolate Belga', priceDelta: '3,50' },
        { name: 'Pistache', priceDelta: 6 },
      ],
    },
  ]);
  assert.equal(normalized[0].items[0].priceDelta, 3.5);

  const optionMap = new Map([[10, normalized]]);
  const [enriched] = enrichMenuItemsWithCosts(
    [{ id: 10, name: 'Brownie', sale_price: 20, target_margin_pct: 60 }],
    [
      { menu_item_id: 10, stock_item_id: 1, quantity_required: 0.2, stock_unit_cost: 30 }, // 6.00
      { menu_item_id: 10, stock_item_id: 2, quantity_required: 0.1, stock_unit_cost: 20 }, // 2.00
    ],
    optionMap
  );
  assert.equal(enriched.calculatedCost, 8);
  assert.equal(enriched.currentMarginPct, 60);
  assert.equal(enriched.suggestedPrice, 20);
  assert.equal(enriched.optionGroups.length, 1);
});
