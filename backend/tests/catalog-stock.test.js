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
  normalizeWeightUnit,
  parsePackageWeight,
  recordStockMovement,
} from '../src/services/stockService.js';
import {
  extractMeasureFromText,
  lookupNetworkPrice,
  normalizePriceForTarget,
  parseBrazilianNumber,
  parsePriceFromHtml,
  resolveTargetMeasure,
  searchMarketplacesByPrompt,
  validateNetworkSourceUrl,
} from '../src/services/priceSearchService.js';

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

test('Package weight validation supports weight/volume units and rejects invalid weights', () => {
  assert.deepEqual(parsePackageWeight(395, 'g', 'un'), {
    packageWeight: 395,
    packageWeightUnit: 'g',
  });
  assert.deepEqual(parsePackageWeight('1,250', 'KG', 'un'), {
    packageWeight: 1.25,
    packageWeightUnit: 'kg',
  });
  assert.deepEqual(parsePackageWeight('', 'g', 'un'), {
    packageWeight: null,
    packageWeightUnit: null,
  });
  assert.equal(normalizeWeightUnit('l', 'g'), 'L');
  assert.throws(
    () => parsePackageWeight(-10, 'g', 'un'),
    (err) => err.status === 400 && err.code === 'VALIDATION_ERROR'
  );
  assert.throws(
    () => parsePackageWeight(0, 'kg', 'un'),
    (err) => err.status === 400 && err.code === 'VALIDATION_ERROR'
  );
  assert.throws(
    () => parsePackageWeight(500, 'tonelada', 'un'),
    (err) => err.status === 400 && err.code === 'VALIDATION_ERROR'
  );
});

test('parseBrazilianNumber, extractMeasureFromText and parsePriceFromHtml avoid installments/shipping traps', () => {
  assert.equal(parseBrazilianNumber('1.250'), 1250);
  assert.equal(parseBrazilianNumber('1.250,90'), 1250.9);
  assert.equal(parseBrazilianNumber('39.90'), 39.9);

  const m1 = extractMeasureFromText('Chocolate Meio Amargo 1,01kg Callebaut');
  assert.equal(m1.category, 'MASS');
  assert.equal(m1.totalBaseQty, 1010);

  const mKit = extractMeasureFromText('Kit 6 Leite Condensado Moça 395gr');
  assert.equal(mKit.packCount, 6);
  assert.equal(mKit.totalBaseQty, 2370);
  assert.equal(mKit.label, '6x 395 g');

  const htmlWithTraps = `
    <html>
      <head><title>Chocolate Belga 1kg</title></head>
      <body>
        <script>const promo = "R$ 1,99";</script>
        <p>Cupom R$ 5,00 OFF • Frete R$ 14,90</p>
        <p>Por apenas R$ 89,90 ou 10x de R$ 8,99 sem juros</p>
      </body>
    </html>
  `;
  const parsedTraps = parsePriceFromHtml(htmlWithTraps);
  assert.equal(parsedTraps.price, 89.9);

  const htmlGraph = `
    <html><head><title>Loja</title>
    <script type="application/ld+json">
      {"@graph": [{"@type": "Organization", "name": "Loja"}, {"@type": "Product", "name": "Cacau 100% 500g", "offers": {"priceCurrency": "BRL", "price": "54.90"}}]}
    </script></head></html>
  `;
  const parsedGraph = parsePriceFromHtml(htmlGraph);
  assert.equal(parsedGraph.title, 'Cacau 100% 500g');
  assert.equal(parsedGraph.price, 54.9);
});

test('Price search normalizes pack/weight prices, rejects cheap outliers and parses organic Amazon cards', async () => {
  // 2kg listing (R$ 90.00) normalized to 1kg stock item = R$ 45.00
  const norm2kg = normalizePriceForTarget(90, 110, 'Chocolate em Barra 2kg', {
    category: 'MASS',
    totalBaseQty: 1000,
    label: '1 kg',
  });
  assert.equal(norm2kg.priceNormalized, true);
  assert.equal(norm2kg.effectivePrice, 45);
  assert.equal(norm2kg.effectiveOriginalPrice, 55);

  const seenUrls = [];
  const mockFetcher = async (url) => {
    seenUrls.push(url);
    if (url.includes('mercadolibre.com')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            results: [
              // Outlier barato irrelevante (espátula ou amostra) deve ser rejeitado
              { title: 'Espátula de Silicone', price: 4.5, permalink: 'https://ml/bad' },
              { title: 'Chocolate Meio Amargo Barra 1kg', price: 48.0, permalink: 'https://ml/1kg' },
              { title: 'Chocolate Meio Amargo Pacote 2kg', price: 86.0, original_price: 100.0, permalink: 'https://ml/2kg' },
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
            <div data-component-type="s-search-result" data-asin="B0SPONS001">
              <span>Patrocinado</span>
              <h2><span>Forma de Silicone Pequena</span></h2>
              <span class="a-price-whole">12</span><span class="a-price-fraction">90</span>
            </div>
            <div data-component-type="s-search-result" data-asin="B0CHOC1000">
              <h2><span>Chocolate Meio Amargo Callebaut 1kg</span></h2>
              <span class="a-price"><span class="a-price-whole">49</span><span class="a-price-fraction">90</span></span>
              <span class="a-text-price">R$ 59,90</span>
            </div>
          `;
        },
      };
    }
    return { ok: false, status: 404, async text() { return ''; } };
  };

  const mlAndAmazon = await searchMarketplacesByPrompt(
    {
      prompt: 'chocolate meio amargo',
      marketplaces: ['mercadolivre', 'amazon'],
      unit: 'un',
      packageWeight: 1,
      packageWeightUnit: 'kg',
      referenceCost: 50,
    },
    mockFetcher
  );

  const mlRes = mlAndAmazon.results.find((r) => r.marketplace === 'mercadolivre');
  assert.equal(mlRes.success, true);
  assert.equal(mlRes.foundPrice, 43); // 2kg por 86.00 normalizado para 1kg = 43.00
  assert.equal(mlRes.listingPrice, 86);
  assert.equal(mlRes.priceNormalized, true);

  const amazonRes = mlAndAmazon.results.find((r) => r.marketplace === 'amazon');
  assert.equal(amazonRes.success, true);
  assert.equal(amazonRes.foundPrice, 49.9);
  assert.equal(amazonRes.originalPrice, 59.9);
  assert.equal(amazonRes.sourceUrl, 'https://www.amazon.com.br/dp/B0CHOC1000');

  // lookupNetworkPrice anexa package_weight + package_weight_unit automaticamente ao termo
  seenUrls.length = 0;
  await lookupNetworkPrice(
    {
      name: 'Leite Condensado Moça',
      unit: 'un',
      package_weight: 395,
      package_weight_unit: 'g',
      network_search_query: 'leite condensado moca',
      network_marketplaces: 'mercadolivre',
      unit_cost: 7.5,
    },
    async (url) => {
      seenUrls.push(url);
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            results: [
              { title: 'Kit 3x Leite Condensado Moça 395g', price: 21.0, permalink: 'https://ml/kit3' },
            ],
          };
        },
      };
    }
  ).then((quote) => {
    assert.equal(quote.foundPrice, 7); // 21.00 / 3 = 7.00 por unidade de 395g
    assert.equal(quote.priceNormalized, true);
    assert.match(seenUrls[0], /395g/);
  });
});

test('Price search strips ML installment traps, guards SSRF URLs and keeps kg target semantics', async () => {
  // SSRF validation rejects localhost, private IPs, metadata endpoints and plain HTTP
  assert.throws(() => validateNetworkSourceUrl('http://127.0.0.1:5433'), (err) => err.status === 400);
  assert.throws(() => validateNetworkSourceUrl('https://169.254.169.254/latest'), (err) => err.status === 400);
  assert.throws(() => validateNetworkSourceUrl('https://localhost:3001/api'), (err) => err.status === 400);
  assert.throws(() => validateNetworkSourceUrl('https://10.0.0.5/admin'), (err) => err.status === 400);
  assert.throws(() => validateNetworkSourceUrl('https://user:pass@exemplo.com.br'), (err) => err.status === 400);
  assert.equal(
    validateNetworkSourceUrl('https://www.lojaexemplo.com.br/chocolate-1kg'),
    'https://www.lojaexemplo.com.br/chocolate-1kg'
  );

  // Semântica unidade vs package_weight: unit='kg' mantém alvo 1 kg mesmo com embalagem 500 g
  const kgTarget = resolveTargetMeasure({
    unit: 'kg',
    package_weight: 500,
    package_weight_unit: 'g',
  });
  assert.equal(kgTarget.totalBaseQty, 1000);
  assert.equal(kgTarget.label, '1 kg');

  const unTarget = resolveTargetMeasure({
    unit: 'un',
    package_weight: 395,
    package_weight_unit: 'g',
  });
  assert.equal(unTarget.totalBaseQty, 395);

  // Fallback HTML do Mercado Livre ignora parcela (12x R$ 4,90) e extrai preço à vista (R$ 49,90) + anterior (R$ 60,00)
  const mlFallbackOutcome = await searchMarketplacesByPrompt(
    {
      prompt: 'chocolate belga 1kg',
      marketplaces: ['mercadolivre'],
      unit: 'kg',
    },
    async (url) => {
      if (url.includes('api.mercadolibre.com')) {
        return { ok: false, status: 403, async json() { return {}; } };
      }
      return {
        ok: true,
        status: 200,
        async text() {
          return `
            <div class="poly-card">
              <a class="poly-component__title" href="https://www.mercadolivre.com.br/choc-1kg">Chocolate Belga 1kg</a>
              <s class="andes-money-amount--previous"><span class="andes-money-amount__fraction">60</span><span class="andes-money-amount__cents">00</span></s>
              <div class="poly-price__current">
                <span class="andes-money-amount__fraction">49</span><span class="andes-money-amount__cents">90</span>
              </div>
              <div class="poly-price__installments">12x <span class="andes-money-amount__fraction">4</span><span class="andes-money-amount__cents">90</span></div>
            </div>
          `;
        },
      };
    }
  );
  assert.equal(mlFallbackOutcome.results[0].success, true);
  assert.equal(mlFallbackOutcome.results[0].foundPrice, 49.9);
  assert.equal(mlFallbackOutcome.results[0].originalPrice, 60);
});
