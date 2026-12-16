import { fileURLToPath } from 'node:url';
import { env } from '../config/env.js';
import { hashPassword } from '../services/authService.js';
import { generateAllMarginSuggestions } from '../services/pricingSuggestionService.js';
import { runMigrations } from './migrate.js';
import { defaultPool } from './pool.js';

export async function runSeed(db = defaultPool) {
  await runMigrations(db);
  const tenantId = env.defaultTenantId || 1;

  await db.query(
    `INSERT INTO tenants (id, slug, name, active)
     VALUES ($1, $2, 'Dociê Confeitaria', TRUE)
     ON CONFLICT (id) DO NOTHING`,
    [tenantId, env.defaultTenantSlug || 'docie-principal']
  );

  // 1. Admin User & Tenant Membership
  const adminPasswordHash = hashPassword(env.adminPassword);
  await db.query(
    `INSERT INTO users (name, email, password_hash, role)
     VALUES ($1, $2, $3, 'ADMIN')
     ON CONFLICT (email) DO NOTHING`,
    ['Administrador Dociê', env.adminEmail, adminPasswordHash]
  );

  const { rows: adminRows } = await db.query(
    `SELECT id, role FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1`,
    [env.adminEmail]
  );
  if (adminRows[0]) {
    await db.query(
      `INSERT INTO user_tenants (user_id, tenant_id, role, is_default, active)
       VALUES ($1, $2, $3, TRUE, TRUE)
       ON CONFLICT (user_id, tenant_id) DO NOTHING`,
      [adminRows[0].id, tenantId, adminRows[0].role]
    );
  }

  // 2. Stock items (only seed if empty for initial tenant)
  const { rows: existingStock } = await db.query(
    `SELECT COUNT(*)::int AS total FROM stock_items WHERE tenant_id = $1`,
    [tenantId]
  );
  if (existingStock[0].total === 0) {
    const stockData = [
      {
        name: 'Chocolate Meio Amargo 50%',
        sku: 'INS-CHOC50',
        category: 'Chocolates',
        unit: 'kg',
        quantity: 8.5,
        min_quantity: 3.0,
        unit_cost: 48.9,
        reference_cost: 54.9,
        network_search_query: 'chocolate meio amargo 1kg',
      },
      {
        name: 'Leite Condensado Integral 395g',
        sku: 'INS-LC395',
        category: 'Laticínios',
        unit: 'un',
        quantity: 28,
        min_quantity: 12,
        unit_cost: 6.4,
        reference_cost: 6.8,
        network_search_query: 'leite condensado 395g',
      },
      {
        name: 'Creme de Leite UHT 200g',
        sku: 'INS-CL200',
        category: 'Laticínios',
        unit: 'un',
        quantity: 24,
        min_quantity: 10,
        unit_cost: 3.6,
        reference_cost: 3.8,
        network_search_query: 'creme de leite 200g',
      },
      {
        name: 'Morango Fresco Bandeja 250g',
        sku: 'INS-MOR250',
        category: 'Frutas',
        unit: 'un',
        quantity: 10,
        min_quantity: 5,
        unit_cost: 11.5,
        reference_cost: 12.0,
        network_search_query: 'morango fresco bandeja',
      },
      {
        name: 'Manteiga Extra Sem Sal',
        sku: 'INS-MANT1K',
        category: 'Laticínios',
        unit: 'kg',
        quantity: 4.0,
        min_quantity: 2.0,
        unit_cost: 52.0,
        reference_cost: 52.0,
        network_search_query: 'manteiga sem sal 1kg',
      },
      {
        name: 'Pistache Torrado Sem Casca',
        sku: 'INS-PIST1K',
        category: 'Oleaginosas',
        unit: 'kg',
        quantity: 0.8,
        min_quantity: 1.5,
        unit_cost: 174.0,
        reference_cost: 160.0,
        network_search_query: 'pistache sem casca 1kg',
      },
      {
        name: 'Embalagem Caixa 6 Doces',
        sku: 'EMB-CX6',
        category: 'Embalagens',
        unit: 'un',
        quantity: 45,
        min_quantity: 20,
        unit_cost: 2.2,
        reference_cost: 2.2,
        network_search_query: 'caixa brigadeiro 6 doces',
      },
    ];

    const stockIds = {};
    for (const s of stockData) {
      const { rows } = await db.query(
        `INSERT INTO stock_items (
          name, sku, category, unit, quantity, min_quantity, unit_cost, reference_cost, network_search_query, tenant_id
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
        RETURNING id`,
        [
          s.name,
          s.sku,
          s.category,
          s.unit,
          s.quantity,
          s.min_quantity,
          s.unit_cost,
          s.reference_cost,
          s.network_search_query,
          tenantId,
        ]
      );
      stockIds[s.sku] = rows[0].id;
    }

    // 3. Menu items + recipes
    const menuSeed = [
      {
        name: 'Caixa 6 Brigadeiros Belga',
        category: 'Brigadeiros',
        description: 'Seis brigadeiros artesanais feitos com chocolate meio amargo 50% e confeitos nobres.',
        sale_price: 32.0,
        target_margin_pct: 62,
        featured: true,
        ingredients: [
          { sku: 'INS-CHOC50', qty: 0.12 },
          { sku: 'INS-LC395', qty: 0.5 },
          { sku: 'INS-MANT1K', qty: 0.03 },
          { sku: 'EMB-CX6', qty: 1 },
        ],
      },
      {
        name: 'Bolo no Pote Morango & Ninho',
        category: 'Bolos no Pote',
        description: 'Camadas generosas de massa fofinha, creme de Ninho e morangos frescos.',
        sale_price: 22.0,
        target_margin_pct: 60,
        featured: true,
        ingredients: [
          { sku: 'INS-LC395', qty: 0.45 },
          { sku: 'INS-CL200', qty: 0.5 },
          { sku: 'INS-MOR250', qty: 0.4 },
        ],
      },
      {
        name: 'Brownie Recheado Chocolate 50%',
        category: 'Brownies',
        description: 'Casquinha crocante e interior úmido com ganache intensa de chocolate meio amargo.',
        sale_price: 18.5,
        target_margin_pct: 60,
        featured: false,
        ingredients: [
          { sku: 'INS-CHOC50', qty: 0.1 },
          { sku: 'INS-MANT1K', qty: 0.04 },
          { sku: 'INS-LC395', qty: 0.2 },
        ],
      },
      {
        name: 'Fatia Torta Pistache & Ganache',
        category: 'Tortas',
        description: 'Torta cremosa de pistache torrado coberta com ganache brilhante.',
        sale_price: 26.0,
        target_margin_pct: 60,
        featured: true,
        ingredients: [
          { sku: 'INS-PIST1K', qty: 0.05 },
          { sku: 'INS-CHOC50', qty: 0.06 },
          { sku: 'INS-CL200', qty: 0.4 },
        ],
      },
      {
        name: 'Bombom Aberto de Morango',
        category: 'Sobremesas',
        description: 'Morangos selecionados, brigadeiro branco cremoso e cobertura de chocolate.',
        sale_price: 17.0,
        target_margin_pct: 58,
        featured: false,
        ingredients: [
          { sku: 'INS-MOR250', qty: 0.35 },
          { sku: 'INS-LC395', qty: 0.35 },
          { sku: 'INS-CHOC50', qty: 0.05 },
        ],
      },
    ];

    for (const m of menuSeed) {
      const { rows } = await db.query(
        `INSERT INTO menu_items (name, category, description, sale_price, target_margin_pct, prepared_quantity, available, featured, tenant_id)
         VALUES ($1,$2,$3,$4,$5,$6,TRUE,$7,$8)
         RETURNING id`,
        [m.name, m.category, m.description, m.sale_price, m.target_margin_pct, m.prepared_quantity ?? 10, m.featured, tenantId]
      );
      const menuId = rows[0].id;
      for (const ing of m.ingredients) {
        await db.query(
          `INSERT INTO menu_item_ingredients (menu_item_id, stock_item_id, quantity_required)
           VALUES ($1, $2, $3)`,
          [menuId, stockIds[ing.sku], ing.qty]
        );
      }
    }

    await generateAllMarginSuggestions(db, 3, tenantId);
  }

  // 4. Service Areas
  const areas = [
    { neighborhood: 'Centro', city: 'São Paulo', delivery_fee: 6.0, free_shipping_min_order: 80.0, estimated_minutes: 25 },
    { neighborhood: 'Jardins', city: 'São Paulo', delivery_fee: 9.0, free_shipping_min_order: 100.0, estimated_minutes: 35 },
    { neighborhood: 'Vila Mariana', city: 'São Paulo', delivery_fee: 11.0, free_shipping_min_order: 120.0, estimated_minutes: 40 },
    { neighborhood: 'Pinheiros', city: 'São Paulo', delivery_fee: 12.0, free_shipping_min_order: null, estimated_minutes: 45 },
    { neighborhood: 'Moema', city: 'São Paulo', delivery_fee: 14.0, free_shipping_min_order: null, estimated_minutes: 50 },
  ];

  for (const area of areas) {
    await db.query(
      `INSERT INTO service_areas (tenant_id, neighborhood, city, delivery_fee, free_shipping_min_order, estimated_minutes, active)
       VALUES ($1,$2,$3,$4,$5,$6,TRUE)
       ON CONFLICT (tenant_id, neighborhood) DO NOTHING`,
      [tenantId, area.neighborhood, area.city, area.delivery_fee, area.free_shipping_min_order, area.estimated_minutes]
    );
  }

  // 5. Coupons
  const coupons = [
    {
      code: 'DOCIE10',
      description: '10% de desconto em pedidos a partir de R$ 30',
      discount_type: 'PERCENT',
      discount_value: 10,
      min_order_value: 30,
      max_discount_value: 25,
    },
    {
      code: 'BEMVINDO15',
      description: 'R$ 15 de desconto em pedidos acima de R$ 60',
      discount_type: 'FIXED',
      discount_value: 15,
      min_order_value: 60,
      max_discount_value: null,
    },
  ];

  for (const c of coupons) {
    await db.query(
      `INSERT INTO coupons (tenant_id, code, description, discount_type, discount_value, min_order_value, max_discount_value, active)
       VALUES ($1,$2,$3,$4,$5,$6,$7,TRUE)
       ON CONFLICT (tenant_id, code) DO NOTHING`,
      [tenantId, c.code, c.description, c.discount_type, c.discount_value, c.min_order_value, c.max_discount_value]
    );
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runSeed()
    .then(async () => {
      console.log('Dados iniciais populados com sucesso.');
      await defaultPool.end();
    })
    .catch(async (err) => {
      console.error('Erro ao popular banco:', err);
      await defaultPool.end();
      process.exit(1);
    });
}
