import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Router } from 'express';
import { withTransaction } from '../db/pool.js';
import { requireAdmin } from '../middleware/authMiddleware.js';
import { roundCurrency } from '../services/couponService.js';
import {
  listIntegrations,
  propagateOrderStatusToChannel,
  simulateSandboxOrder,
  syncChannelNow,
  updateIntegration,
} from '../services/channels/channelSyncService.js';
import {
  INVENTORY_MODES,
  enqueueAvailabilitySyncForMenuItems,
  recalculateStockImpact,
} from '../services/channels/sharedInventoryService.js';
import { updateOrderStatus } from '../services/orderService.js';
import { generatePixCharge, getStorePixSettings } from '../services/pixService.js';
import { getPublicStoreProfile, updateStoreProfile } from '../services/storeProfileService.js';
import {
  checkAndSaveStockItemPrice,
  normalizeMarketplaces,
  runBatchNetworkPriceCheck,
  searchMarketplacesByPrompt,
} from '../services/priceSearchService.js';
import {
  calculateMenuItemCost,
  calculateSuggestedPrice,
  generateAllMarginSuggestions,
  generateSuggestionsForStockChange,
} from '../services/pricingSuggestionService.js';

function resolveFallbackUploadsDir() {
  try {
    return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'uploads');
  } catch {
    return '/tmp/docie-uploads';
  }
}

export function createAdminRouter(db, options = {}) {
  const router = Router();
  const fetcher = options.fetcher || globalThis.fetch;
  const disableLocalUploads = Boolean(options.disableLocalUploads);
  const uploadsDir = options.uploadsDir || resolveFallbackUploadsDir();

  router.use(requireAdmin);

  // Image upload for menu items (accepts base64 data URL, saves to /uploads, returns /api/uploads/<file>)
  router.post('/uploads/image', async (req, res, next) => {
    try {
      const { dataUrl } = req.body || {};
      if (!dataUrl || typeof dataUrl !== 'string') {
        return res.status(400).json({ error: 'Arquivo de imagem inválido.' });
      }

      const match = dataUrl.match(/^data:(image\/(?:jpeg|jpg|png|webp|gif));base64,([A-Za-z0-9+/=]+)$/);
      if (!match) {
        return res
          .status(400)
          .json({ error: 'Formato não suportado. Use JPG, PNG, WebP ou GIF.' });
      }

      const mime = match[1];
      const buffer = Buffer.from(match[2], 'base64');
      if (buffer.length > 5 * 1024 * 1024) {
        return res.status(413).json({ error: 'A imagem excede o limite de 5 MB.' });
      }

      const extMap = {
        'image/jpeg': 'jpg',
        'image/jpg': 'jpg',
        'image/png': 'png',
        'image/webp': 'webp',
        'image/gif': 'gif',
      };
      const ext = extMap[mime] || 'jpg';
      const filename = `menu-${crypto.randomBytes(8).toString('hex')}.${ext}`;

      if (!disableLocalUploads) {
        try {
          await fs.mkdir(uploadsDir, { recursive: true });
          await fs.writeFile(path.join(uploadsDir, filename), buffer);
        } catch {
          // Ignore read-only/ephemeral disk errors; image is persisted in PostgreSQL below
        }
      }

      await db.query(
        `INSERT INTO uploaded_images (filename, mime_type, data)
         VALUES ($1, $2, $3)
         ON CONFLICT (filename) DO UPDATE SET mime_type = EXCLUDED.mime_type, data = EXCLUDED.data`,
        [filename, mime, buffer]
      );

      res.status(201).json({ url: `/api/uploads/${filename}` });
    } catch (err) {
      next(err);
    }
  });

  // Dashboard metrics
  router.get('/dashboard', async (_req, res, next) => {
    try {
      const [ordersRes, revenueRes, lowStockRes, promoStockRes, suggestionsRes] = await Promise.all([
        db.query(
          `SELECT status, COUNT(*)::int AS count
           FROM orders
           GROUP BY status`
        ),
        db.query(
          `SELECT
             COALESCE(SUM(CASE WHEN status <> 'CANCELADO' THEN total ELSE 0 END), 0) AS total_revenue,
             COUNT(CASE WHEN status <> 'CANCELADO' THEN 1 END)::int AS active_orders_count,
             COUNT(CASE WHEN status = 'PENDENTE' THEN 1 END)::int AS pending_orders_count
           FROM orders`
        ),
        db.query(
          `SELECT COUNT(*)::int AS low_stock_count
           FROM stock_items
           WHERE quantity <= min_quantity`
        ),
        db.query(
          `SELECT COUNT(*)::int AS promo_found_count
           FROM stock_items
           WHERE is_promotion_found = TRUE`
        ),
        db.query(
          `SELECT COUNT(*)::int AS pending_suggestions_count
           FROM price_suggestions
           WHERE status = 'PENDING'`
        ),
      ]);

      res.json({
        ordersByStatus: ordersRes.rows,
        revenue: revenueRes.rows[0],
        lowStockCount: lowStockRes.rows[0].low_stock_count,
        promoFoundCount: promoStockRes.rows[0].promo_found_count,
        pendingSuggestionsCount: suggestionsRes.rows[0].pending_suggestions_count,
      });
    } catch (err) {
      next(err);
    }
  });

  // --- ORDERS ---
  router.get('/orders', async (req, res, next) => {
    try {
      const { status } = req.query;
      const params = [];
      let whereClause = '';
      if (status && status !== 'TODOS') {
        params.push(status);
        whereClause = 'WHERE o.status = $1';
      }

      const { rows: orders } = await db.query(
        `SELECT o.*, sa.estimated_minutes
         FROM orders o
         LEFT JOIN service_areas sa ON sa.id = o.service_area_id
         ${whereClause}
         ORDER BY o.created_at DESC`,
        params
      );

      const orderIds = orders.map((o) => o.id);
      let itemsByOrder = new Map();
      if (orderIds.length > 0) {
        const { rows: items } = await db.query(
          `SELECT * FROM order_items WHERE order_id = ANY($1::int[]) ORDER BY id`,
          [orderIds]
        );
        for (const item of items) {
          if (!itemsByOrder.has(item.order_id)) {
            itemsByOrder.set(item.order_id, []);
          }
          itemsByOrder.get(item.order_id).push(item);
        }
      }

      res.json({
        orders: orders.map((o) => ({ ...o, items: itemsByOrder.get(o.id) || [] })),
      });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/orders/:id/status', async (req, res, next) => {
    try {
      const orderId = Number(req.params.id);
      const { status } = req.body || {};
      const order = await updateOrderStatus(db, orderId, status);
      const channelSync = await propagateOrderStatusToChannel(db, order, status, fetcher);
      res.json({ order, channelSync });
    } catch (err) {
      next(err);
    }
  });

  // --- STOCK / INVENTORY ---
  router.get('/stock', async (_req, res, next) => {
    try {
      const { rows } = await db.query(
        `SELECT *, (quantity <= min_quantity) AS is_low_stock
         FROM stock_items
         ORDER BY is_promotion_found DESC, (quantity <= min_quantity) DESC, name ASC`
      );
      res.json({ items: rows });
    } catch (err) {
      next(err);
    }
  });

  router.post('/stock', async (req, res, next) => {
    try {
      const {
        name,
        sku,
        category = 'Ingredientes',
        unit = 'un',
        quantity = 0,
        minQuantity = 0,
        unitCost = 0,
        referenceCost,
        networkSearchQuery,
        networkSourceUrl,
        networkMarketplaces,
        autoSearchEnabled = true,
      } = req.body || {};

      if (!name?.trim()) {
        return res.status(400).json({ error: 'Nome do produto de estoque é obrigatório.' });
      }

      const cleanUnitCost = roundCurrency(unitCost);
      const cleanRefCost =
        referenceCost !== undefined && referenceCost !== null && referenceCost !== ''
          ? roundCurrency(referenceCost)
          : cleanUnitCost;
      const marketplacesCsv = normalizeMarketplaces(networkMarketplaces).join(',');

      const { rows } = await db.query(
        `INSERT INTO stock_items (
          name, sku, category, unit, quantity, min_quantity, unit_cost,
          reference_cost, network_search_query, network_source_url, network_marketplaces, auto_search_enabled
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
        RETURNING *`,
        [
          name.trim(),
          sku?.trim() || null,
          category.trim(),
          unit.trim(),
          Number(quantity),
          Number(minQuantity),
          cleanUnitCost,
          cleanRefCost,
          networkSearchQuery?.trim() || name.trim(),
          networkSourceUrl?.trim() || null,
          marketplacesCsv,
          Boolean(autoSearchEnabled),
        ]
      );

      if (Number(quantity) > 0) {
        await db.query(
          `INSERT INTO stock_movements (stock_item_id, movement_type, quantity_delta, unit_cost_snapshot, reason)
           VALUES ($1, 'IN', $2, $3, 'Cadastro inicial no estoque')`,
          [rows[0].id, Number(quantity), cleanUnitCost]
        );
      }

      res.status(201).json({ item: rows[0] });
    } catch (err) {
      next(err);
    }
  });

  router.put('/stock/:id', async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const { rows: existingRows } = await db.query(`SELECT * FROM stock_items WHERE id = $1`, [id]);
      if (existingRows.length === 0) {
        return res.status(404).json({ error: 'Item de estoque não encontrado.' });
      }
      const existing = existingRows[0];

      const {
        name = existing.name,
        sku = existing.sku,
        category = existing.category,
        unit = existing.unit,
        quantity = existing.quantity,
        minQuantity = existing.min_quantity,
        unitCost = existing.unit_cost,
        referenceCost = existing.reference_cost,
        networkSearchQuery = existing.network_search_query,
        networkSourceUrl = existing.network_source_url,
        networkMarketplaces = existing.network_marketplaces,
        autoSearchEnabled = existing.auto_search_enabled,
      } = req.body || {};

      const previousCost = Number(existing.unit_cost);
      const nextCost = roundCurrency(unitCost);
      const marketplacesCsv = normalizeMarketplaces(networkMarketplaces).join(',');

      const { rows: updated } = await db.query(
        `UPDATE stock_items
         SET name = $1,
             sku = $2,
             category = $3,
             unit = $4,
             quantity = $5,
             min_quantity = $6,
             unit_cost = $7,
             reference_cost = $8,
             network_search_query = $9,
             network_source_url = $10,
             network_marketplaces = $11,
             auto_search_enabled = $12,
             updated_at = NOW()
         WHERE id = $13
         RETURNING *`,
        [
          name.trim(),
          sku?.trim() || null,
          category.trim(),
          unit.trim(),
          Number(quantity),
          Number(minQuantity),
          nextCost,
          referenceCost !== null && referenceCost !== '' ? roundCurrency(referenceCost) : null,
          networkSearchQuery?.trim() || null,
          networkSourceUrl?.trim() || null,
          marketplacesCsv,
          Boolean(autoSearchEnabled),
          id,
        ]
      );

      let suggestions = [];
      if (nextCost !== previousCost) {
        suggestions = await generateSuggestionsForStockChange(db, id, previousCost, nextCost, {
          isPromotion: nextCost < previousCost,
          stockItemName: updated[0].name,
        });
      }

      res.json({ item: updated[0], suggestions });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/stock/:id', async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const { rows } = await db.query(`DELETE FROM stock_items WHERE id = $1 RETURNING id`, [id]);
      if (rows.length === 0) {
        return res.status(404).json({ error: 'Item de estoque não encontrado.' });
      }
      res.json({ deleted: true });
    } catch (err) {
      if (err.code === '23503') {
        return res.status(409).json({
          error: 'Este insumo está vinculado à ficha técnica de produtos do cardápio. Remova-o das receitas antes de excluir.',
        });
      }
      next(err);
    }
  });

  router.post('/stock/:id/movement', async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const { movementType = 'IN', quantity, reason } = req.body || {};
      const qty = Number(quantity);
      if (!Number.isFinite(qty) || qty === 0) {
        return res.status(400).json({ error: 'Informe uma quantidade válida diferente de zero.' });
      }

      const delta = movementType === 'OUT' ? -Math.abs(qty) : movementType === 'IN' ? Math.abs(qty) : qty;

      const result = await withTransaction(db, async (client) => {
        const { rows } = await client.query(
          `UPDATE stock_items
           SET quantity = quantity + $1, updated_at = NOW()
           WHERE id = $2
           RETURNING *`,
          [delta, id]
        );
        if (rows.length === 0) {
          const err = new Error('Item de estoque não encontrado.');
          err.status = 404;
          throw err;
        }
        await client.query(
          `INSERT INTO stock_movements (stock_item_id, movement_type, quantity_delta, unit_cost_snapshot, reason)
           VALUES ($1, $2, $3, $4, $5)`,
          [id, movementType, delta, rows[0].unit_cost, reason?.trim() || 'Movimentação manual']
        );
        return rows[0];
      });

      await recalculateStockImpact(db, [id]);
      res.json({ item: result });
    } catch (err) {
      next(err);
    }
  });

  router.get('/stock/:id/quotes', async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const { rows } = await db.query(
        `SELECT * FROM stock_price_quotes WHERE stock_item_id = $1 ORDER BY checked_at DESC LIMIT 20`,
        [id]
      );
      res.json({ quotes: rows });
    } catch (err) {
      next(err);
    }
  });

  // Ad-hoc prompt search across Mercado Livre, Shopee, and Amazon
  router.post('/stock/search-prompt', async (req, res) => {
    try {
      const { prompt, marketplaces, referenceCost = 0, unitCost = 0 } = req.body || {};
      const outcome = await searchMarketplacesByPrompt(
        { prompt, marketplaces, referenceCost, unitCost },
        fetcher
      );
      res.json(outcome);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // Trigger network price lookup for one item (supports custom prompt & marketplaces)
  router.post('/stock/:id/check-price', async (req, res) => {
    try {
      const id = Number(req.params.id);
      const { applyToCost = false, prompt, marketplaces } = req.body || {};
      const result = await checkAndSaveStockItemPrice(
        db,
        id,
        { applyToCost, prompt, marketplaces },
        fetcher
      );
      res.json(result);
    } catch (err) {
      res.status(422).json({
        error: err.message,
        marketplaceResults: err.marketplaceResults || [],
      });
    }
  });

  // Trigger batch network price lookup for all auto-enabled stock items
  router.post('/stock/check-all-prices', async (req, res, next) => {
    try {
      const { applyToCost = false } = req.body || {};
      const results = await runBatchNetworkPriceCheck(db, { applyToCost }, fetcher);
      res.json({ results });
    } catch (err) {
      next(err);
    }
  });

  // Apply latest found network price as the item's unit_cost and generate menu suggestions
  router.post('/stock/:id/apply-network-price', async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const { rows } = await db.query(`SELECT * FROM stock_items WHERE id = $1`, [id]);
      if (rows.length === 0) {
        return res.status(404).json({ error: 'Item de estoque não encontrado.' });
      }
      const item = rows[0];
      if (!item.last_network_price) {
        return res.status(400).json({ error: 'Este item ainda não possui cotação da rede.' });
      }

      const previousCost = Number(item.unit_cost);
      const newCost = Number(item.last_network_price);

      const { rows: updated } = await db.query(
        `UPDATE stock_items
         SET unit_cost = $1, updated_at = NOW()
         WHERE id = $2
         RETURNING *`,
        [newCost, id]
      );

      await db.query(
        `UPDATE stock_price_quotes
         SET applied_to_cost = TRUE
         WHERE id = (
           SELECT id FROM stock_price_quotes
           WHERE stock_item_id = $1
           ORDER BY checked_at DESC
           LIMIT 1
         )`,
        [id]
      );

      const suggestions = await generateSuggestionsForStockChange(
        db,
        id,
        previousCost,
        newCost,
        {
          isPromotion: item.is_promotion_found || newCost < previousCost,
          stockItemName: item.name,
        }
      );

      res.json({ item: updated[0], suggestions });
    } catch (err) {
      next(err);
    }
  });

  // --- MENU & RECIPES (CARDÁPIO + FICHA TÉCNICA) ---
  router.get('/menu', async (_req, res, next) => {
    try {
      const { rows: items } = await db.query(
        `SELECT * FROM menu_items ORDER BY category ASC, name ASC`
      );
      const { rows: ingredients } = await db.query(
        `SELECT mii.*, si.name AS stock_name, si.unit AS stock_unit, si.unit_cost AS stock_unit_cost
         FROM menu_item_ingredients mii
         JOIN stock_items si ON si.id = mii.stock_item_id
         ORDER BY si.name ASC`
      );

      const ingMap = new Map();
      for (const ing of ingredients) {
        if (!ingMap.has(ing.menu_item_id)) ingMap.set(ing.menu_item_id, []);
        ingMap.get(ing.menu_item_id).push(ing);
      }

      const enriched = items.map((item) => {
        const recipe = ingMap.get(item.id) || [];
        const calculatedCost = roundCurrency(
          recipe.reduce(
            (sum, ing) => sum + Number(ing.quantity_required) * Number(ing.stock_unit_cost),
            0
          )
        );
        const salePrice = Number(item.sale_price);
        const currentMarginPct =
          salePrice > 0 ? roundCurrency(((salePrice - calculatedCost) / salePrice) * 100) : 0;
        const suggestedPrice =
          calculatedCost > 0
            ? calculateSuggestedPrice(calculatedCost, Number(item.target_margin_pct))
            : salePrice;

        return {
          ...item,
          ingredients: recipe,
          calculatedCost,
          currentMarginPct,
          suggestedPrice,
        };
      });

      res.json({ items: enriched });
    } catch (err) {
      next(err);
    }
  });

  router.post('/menu', async (req, res, next) => {
    try {
      const {
        name,
        category = 'Doces',
        description,
        salePrice,
        targetMarginPct = 60,
        preparedQuantity = 0,
        inventoryMode = 'HYBRID',
        imageUrl,
        available = true,
        featured = false,
        ingredients = [],
      } = req.body || {};

      if (!name?.trim() || Number(salePrice) <= 0) {
        return res.status(400).json({ error: 'Nome e preço de venda válido são obrigatórios.' });
      }

      const cleanInventoryMode = INVENTORY_MODES.includes(String(inventoryMode).toUpperCase())
        ? String(inventoryMode).toUpperCase()
        : 'HYBRID';

      const created = await withTransaction(db, async (client) => {
        const { rows } = await client.query(
          `INSERT INTO menu_items (name, category, description, sale_price, target_margin_pct, prepared_quantity, inventory_mode, image_url, available, featured)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
           RETURNING *`,
          [
            name.trim(),
            category.trim(),
            description?.trim() || null,
            roundCurrency(salePrice),
            Number(targetMarginPct),
            Math.max(0, Math.round(Number(preparedQuantity) || 0)),
            cleanInventoryMode,
            imageUrl?.trim() || null,
            Boolean(available),
            Boolean(featured),
          ]
        );
        const menuItem = rows[0];

        for (const ing of ingredients) {
          if (!ing.stockItemId || Number(ing.quantityRequired) <= 0) continue;
          await client.query(
            `INSERT INTO menu_item_ingredients (menu_item_id, stock_item_id, quantity_required)
             VALUES ($1, $2, $3)`,
            [menuItem.id, Number(ing.stockItemId), Number(ing.quantityRequired)]
          );
        }

        return menuItem;
      });

      const cost = await calculateMenuItemCost(db, created.id);
      await enqueueAvailabilitySyncForMenuItems(db, [created.id]);
      res.status(201).json({ item: { ...created, calculatedCost: cost } });
    } catch (err) {
      next(err);
    }
  });

  router.put('/menu/:id', async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const { rows: existingRows } = await db.query(`SELECT * FROM menu_items WHERE id = $1`, [id]);
      if (existingRows.length === 0) {
        return res.status(404).json({ error: 'Produto do cardápio não encontrado.' });
      }
      const existing = existingRows[0];

      const {
        name = existing.name,
        category = existing.category,
        description = existing.description,
        salePrice = existing.sale_price,
        targetMarginPct = existing.target_margin_pct,
        preparedQuantity = existing.prepared_quantity,
        inventoryMode = existing.inventory_mode || 'HYBRID',
        imageUrl = existing.image_url,
        available = existing.available,
        featured = existing.featured,
        ingredients,
      } = req.body || {};

      const cleanInventoryMode = INVENTORY_MODES.includes(String(inventoryMode).toUpperCase())
        ? String(inventoryMode).toUpperCase()
        : 'HYBRID';

      const updated = await withTransaction(db, async (client) => {
        const { rows } = await client.query(
          `UPDATE menu_items
           SET name = $1,
               category = $2,
               description = $3,
               sale_price = $4,
               target_margin_pct = $5,
               prepared_quantity = $6,
               inventory_mode = $7,
               image_url = $8,
               available = $9,
               featured = $10,
               updated_at = NOW()
           WHERE id = $11
           RETURNING *`,
          [
            name.trim(),
            category.trim(),
            description?.trim() || null,
            roundCurrency(salePrice),
            Number(targetMarginPct),
            Math.max(0, Math.round(Number(preparedQuantity) || 0)),
            cleanInventoryMode,
            imageUrl?.trim() || null,
            Boolean(available),
            Boolean(featured),
            id,
          ]
        );

        if (Array.isArray(ingredients)) {
          await client.query(`DELETE FROM menu_item_ingredients WHERE menu_item_id = $1`, [id]);
          for (const ing of ingredients) {
            if (!ing.stockItemId || Number(ing.quantityRequired) <= 0) continue;
            await client.query(
              `INSERT INTO menu_item_ingredients (menu_item_id, stock_item_id, quantity_required)
               VALUES ($1, $2, $3)`,
              [id, Number(ing.stockItemId), Number(ing.quantityRequired)]
            );
          }
        }

        return rows[0];
      });

      const cost = await calculateMenuItemCost(db, updated.id);
      await enqueueAvailabilitySyncForMenuItems(db, [updated.id]);
      res.json({ item: { ...updated, calculatedCost: cost } });
    } catch (err) {
      next(err);
    }
  });

  // Quick update for ready/prepared quantity on a menu item
  router.patch('/menu/:id/prepared-quantity', async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const { preparedQuantity, delta } = req.body || {};

      let rows;
      if (delta !== undefined) {
        const cleanDelta = Math.round(Number(delta) || 0);
        ({ rows } = await db.query(
          `UPDATE menu_items
           SET prepared_quantity = GREATEST(0, prepared_quantity + $1), updated_at = NOW()
           WHERE id = $2
           RETURNING *`,
          [cleanDelta, id]
        ));
      } else {
        const qty = Math.max(0, Math.round(Number(preparedQuantity) || 0));
        ({ rows } = await db.query(
          `UPDATE menu_items
           SET prepared_quantity = $1, updated_at = NOW()
           WHERE id = $2
           RETURNING *`,
          [qty, id]
        ));
      }

      if (rows.length === 0) {
        return res.status(404).json({ error: 'Produto do cardápio não encontrado.' });
      }
      await enqueueAvailabilitySyncForMenuItems(db, [id]);
      res.json({ item: rows[0] });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/menu/:id', async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const { rows } = await db.query(`DELETE FROM menu_items WHERE id = $1 RETURNING id`, [id]);
      if (rows.length === 0) {
        return res.status(404).json({ error: 'Produto do cardápio não encontrado.' });
      }
      res.json({ deleted: true });
    } catch (err) {
      next(err);
    }
  });

  // --- PRICE SUGGESTIONS ---
  router.get('/suggestions', async (req, res, next) => {
    try {
      const { status = 'PENDING' } = req.query;
      const params = [];
      let whereClause = '';
      if (status !== 'ALL') {
        params.push(status);
        whereClause = 'WHERE ps.status = $1';
      }

      const { rows } = await db.query(
        `SELECT ps.*, mi.name AS menu_item_name, mi.sale_price AS live_sale_price,
                mi.target_margin_pct, si.name AS stock_item_name
         FROM price_suggestions ps
         JOIN menu_items mi ON mi.id = ps.menu_item_id
         LEFT JOIN stock_items si ON si.id = ps.trigger_stock_item_id
         ${whereClause}
         ORDER BY ps.created_at DESC`,
        params
      );
      res.json({ suggestions: rows });
    } catch (err) {
      next(err);
    }
  });

  router.post('/suggestions/scan', async (_req, res, next) => {
    try {
      const created = await generateAllMarginSuggestions(db);
      res.json({ createdCount: created.length, suggestions: created });
    } catch (err) {
      next(err);
    }
  });

  router.post('/suggestions/:id/apply', async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const customPrice = req.body?.customPrice;

      const result = await withTransaction(db, async (client) => {
        const { rows } = await client.query(
          `SELECT * FROM price_suggestions WHERE id = $1 FOR UPDATE`,
          [id]
        );
        if (rows.length === 0) {
          const err = new Error('Sugestão não encontrada.');
          err.status = 404;
          throw err;
        }
        const suggestion = rows[0];
        const finalPrice =
          customPrice !== undefined && Number(customPrice) > 0
            ? roundCurrency(customPrice)
            : Number(suggestion.suggested_sale_price);

        const { rows: menuRows } = await client.query(
          `UPDATE menu_items SET sale_price = $1, updated_at = NOW() WHERE id = $2 RETURNING *`,
          [finalPrice, suggestion.menu_item_id]
        );

        const { rows: updatedSug } = await client.query(
          `UPDATE price_suggestions
           SET status = 'APPLIED', suggested_sale_price = $1, resolved_at = NOW()
           WHERE id = $2
           RETURNING *`,
          [finalPrice, id]
        );

        return { suggestion: updatedSug[0], menuItem: menuRows[0] };
      });

      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/suggestions/:id/dismiss', async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const { rows } = await db.query(
        `UPDATE price_suggestions
         SET status = 'DISMISSED', resolved_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [id]
      );
      if (rows.length === 0) {
        return res.status(404).json({ error: 'Sugestão não encontrada.' });
      }
      res.json({ suggestion: rows[0] });
    } catch (err) {
      next(err);
    }
  });

  // --- SERVICE AREAS (ÁREA DE ATENDIMENTO POR BAIRRO) ---
  router.get('/service-areas', async (_req, res, next) => {
    try {
      const { rows } = await db.query(
        `SELECT * FROM service_areas ORDER BY active DESC, neighborhood ASC`
      );
      res.json({ areas: rows });
    } catch (err) {
      next(err);
    }
  });

  // Bulk update minimum order value for free delivery across all (or active) neighborhoods
  router.patch('/service-areas/free-delivery-min', async (req, res, next) => {
    try {
      const { freeShippingMinOrder, onlyActive = false } = req.body || {};
      const parsedValue =
        freeShippingMinOrder === null || freeShippingMinOrder === '' || freeShippingMinOrder === undefined
          ? null
          : roundCurrency(freeShippingMinOrder);

      if (parsedValue !== null && (!Number.isFinite(parsedValue) || parsedValue < 0)) {
        return res
          .status(400)
          .json({ error: 'Informe um valor mínimo válido para entrega grátis.' });
      }

      const whereClause = onlyActive ? 'WHERE active = TRUE' : '';
      const { rows } = await db.query(
        `UPDATE service_areas
         SET free_shipping_min_order = $1, updated_at = NOW()
         ${whereClause}
         RETURNING *`,
        [parsedValue]
      );

      res.json({ updatedCount: rows.length, areas: rows });
    } catch (err) {
      next(err);
    }
  });

  router.post('/service-areas', async (req, res, next) => {
    try {
      const {
        neighborhood,
        city = 'São Paulo',
        deliveryFee = 0,
        freeShippingMinOrder,
        estimatedMinutes = 40,
        active = true,
        notes,
      } = req.body || {};

      if (!neighborhood?.trim()) {
        return res.status(400).json({ error: 'Nome do bairro é obrigatório.' });
      }

      const { rows } = await db.query(
        `INSERT INTO service_areas (neighborhood, city, delivery_fee, free_shipping_min_order, estimated_minutes, active, notes)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         RETURNING *`,
        [
          neighborhood.trim(),
          city.trim(),
          roundCurrency(deliveryFee),
          freeShippingMinOrder !== undefined && freeShippingMinOrder !== null && freeShippingMinOrder !== ''
            ? roundCurrency(freeShippingMinOrder)
            : null,
          Number(estimatedMinutes),
          Boolean(active),
          notes?.trim() || null,
        ]
      );

      res.status(201).json({ area: rows[0] });
    } catch (err) {
      if (err.code === '23505') {
        return res.status(409).json({ error: 'Este bairro já está cadastrado.' });
      }
      next(err);
    }
  });

  router.put('/service-areas/:id', async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const { rows: existingRows } = await db.query(`SELECT * FROM service_areas WHERE id = $1`, [id]);
      if (existingRows.length === 0) {
        return res.status(404).json({ error: 'Bairro não encontrado.' });
      }
      const existing = existingRows[0];

      const {
        neighborhood = existing.neighborhood,
        city = existing.city,
        deliveryFee = existing.delivery_fee,
        freeShippingMinOrder = existing.free_shipping_min_order,
        estimatedMinutes = existing.estimated_minutes,
        active = existing.active,
        notes = existing.notes,
      } = req.body || {};

      const { rows } = await db.query(
        `UPDATE service_areas
         SET neighborhood = $1,
             city = $2,
             delivery_fee = $3,
             free_shipping_min_order = $4,
             estimated_minutes = $5,
             active = $6,
             notes = $7,
             updated_at = NOW()
         WHERE id = $8
         RETURNING *`,
        [
          neighborhood.trim(),
          city.trim(),
          roundCurrency(deliveryFee),
          freeShippingMinOrder !== undefined && freeShippingMinOrder !== null && freeShippingMinOrder !== ''
            ? roundCurrency(freeShippingMinOrder)
            : null,
          Number(estimatedMinutes),
          Boolean(active),
          notes?.trim() || null,
          id,
        ]
      );
      res.json({ area: rows[0] });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/service-areas/:id', async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const { rows } = await db.query(`DELETE FROM service_areas WHERE id = $1 RETURNING id`, [id]);
      if (rows.length === 0) {
        return res.status(404).json({ error: 'Bairro não encontrado.' });
      }
      res.json({ deleted: true });
    } catch (err) {
      if (err.code === '23503') {
        return res.status(409).json({
          error: 'Existem pedidos vinculados a este bairro. Desative o atendimento em vez de excluir.',
        });
      }
      next(err);
    }
  });

  // --- COUPONS ---
  router.get('/coupons', async (_req, res, next) => {
    try {
      const { rows } = await db.query(`SELECT * FROM coupons ORDER BY active DESC, created_at DESC`);
      res.json({ coupons: rows });
    } catch (err) {
      next(err);
    }
  });

  router.post('/coupons', async (req, res, next) => {
    try {
      const {
        code,
        description,
        discountType = 'PERCENT',
        discountValue,
        minOrderValue = 0,
        maxDiscountValue,
        maxUses,
        expiresAt,
        active = true,
      } = req.body || {};

      if (!code?.trim() || Number(discountValue) <= 0) {
        return res.status(400).json({ error: 'Código do cupom e valor do desconto são obrigatórios.' });
      }

      const { rows } = await db.query(
        `INSERT INTO coupons (
          code, description, discount_type, discount_value,
          min_order_value, max_discount_value, max_uses, expires_at, active
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
        RETURNING *`,
        [
          code.trim().toUpperCase(),
          description?.trim() || null,
          discountType,
          roundCurrency(discountValue),
          roundCurrency(minOrderValue),
          maxDiscountValue !== undefined && maxDiscountValue !== null && maxDiscountValue !== ''
            ? roundCurrency(maxDiscountValue)
            : null,
          maxUses !== undefined && maxUses !== null && maxUses !== '' ? Number(maxUses) : null,
          expiresAt || null,
          Boolean(active),
        ]
      );

      res.status(201).json({ coupon: rows[0] });
    } catch (err) {
      if (err.code === '23505') {
        return res.status(409).json({ error: 'Já existe um cupom com este código.' });
      }
      next(err);
    }
  });

  router.put('/coupons/:id', async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const { rows: existingRows } = await db.query(`SELECT * FROM coupons WHERE id = $1`, [id]);
      if (existingRows.length === 0) {
        return res.status(404).json({ error: 'Cupom não encontrado.' });
      }
      const existing = existingRows[0];

      const {
        code = existing.code,
        description = existing.description,
        discountType = existing.discount_type,
        discountValue = existing.discount_value,
        minOrderValue = existing.min_order_value,
        maxDiscountValue = existing.max_discount_value,
        maxUses = existing.max_uses,
        expiresAt = existing.expires_at,
        active = existing.active,
      } = req.body || {};

      const { rows } = await db.query(
        `UPDATE coupons
         SET code = $1,
             description = $2,
             discount_type = $3,
             discount_value = $4,
             min_order_value = $5,
             max_discount_value = $6,
             max_uses = $7,
             expires_at = $8,
             active = $9
         WHERE id = $10
         RETURNING *`,
        [
          code.trim().toUpperCase(),
          description?.trim() || null,
          discountType,
          roundCurrency(discountValue),
          roundCurrency(minOrderValue),
          maxDiscountValue !== undefined && maxDiscountValue !== null && maxDiscountValue !== ''
            ? roundCurrency(maxDiscountValue)
            : null,
          maxUses !== undefined && maxUses !== null && maxUses !== '' ? Number(maxUses) : null,
          expiresAt || null,
          Boolean(active),
          id,
        ]
      );
      res.json({ coupon: rows[0] });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/coupons/:id', async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const { rows } = await db.query(`DELETE FROM coupons WHERE id = $1 RETURNING id`, [id]);
      if (rows.length === 0) {
        return res.status(404).json({ error: 'Cupom não encontrado.' });
      }
      res.json({ deleted: true });
    } catch (err) {
      next(err);
    }
  });

  // --- PIX / STORE PAYMENT SETTINGS ---
  router.get('/settings/pix', async (_req, res, next) => {
    try {
      const settings = await getStorePixSettings(db);
      let preview = null;
      if (settings.pix_enabled && settings.pix_key) {
        preview = await generatePixCharge({
          pixKey: settings.pix_key,
          keyType: settings.pix_key_type,
          merchantName: settings.pix_merchant_name,
          merchantCity: settings.pix_merchant_city,
          amount: 25.0,
          txid: 'TESTE01',
          description: 'Teste PIX Docie',
        });
      }
      res.json({ settings, preview });
    } catch (err) {
      next(err);
    }
  });

  router.put('/settings/pix', async (req, res, next) => {
    try {
      const {
        storeName,
        pixEnabled = true,
        pixKeyType = 'EMAIL',
        pixKey = '',
        pixMerchantName = 'DOCIE CONFEITARIA',
        pixMerchantCity = 'SAO PAULO',
      } = req.body || {};

      if (pixEnabled && !String(pixKey).trim()) {
        return res.status(400).json({ error: 'Informe a chave PIX para ativar a geração automática.' });
      }

      const cleanStoreName = storeName !== undefined ? String(storeName).trim() : '';

      const { rows } = await db.query(
        `INSERT INTO store_settings (
          id, store_name, pix_enabled, pix_key_type, pix_key, pix_merchant_name, pix_merchant_city, updated_at
        ) VALUES (1, COALESCE(NULLIF($1, ''), 'Dociê Confeitaria'), $2, $3, $4, $5, $6, NOW())
        ON CONFLICT (id) DO UPDATE SET
          store_name = COALESCE(NULLIF($1, ''), store_settings.store_name),
          pix_enabled = EXCLUDED.pix_enabled,
          pix_key_type = EXCLUDED.pix_key_type,
          pix_key = EXCLUDED.pix_key,
          pix_merchant_name = EXCLUDED.pix_merchant_name,
          pix_merchant_city = EXCLUDED.pix_merchant_city,
          updated_at = NOW()
        RETURNING *`,
        [
          cleanStoreName,
          Boolean(pixEnabled),
          String(pixKeyType).toUpperCase(),
          String(pixKey).trim(),
          String(pixMerchantName).trim().slice(0, 25) || 'DOCIE CONFEITARIA',
          String(pixMerchantCity).trim().slice(0, 15) || 'SAO PAULO',
        ]
      );

      const settings = rows[0];
      let preview = null;
      if (settings.pix_enabled && settings.pix_key) {
        preview = await generatePixCharge({
          pixKey: settings.pix_key,
          keyType: settings.pix_key_type,
          merchantName: settings.pix_merchant_name,
          merchantCity: settings.pix_merchant_city,
          amount: 25.0,
          txid: 'TESTE01',
          description: 'Teste PIX Docie',
        });
      }

      res.json({ settings, preview });
    } catch (err) {
      next(err);
    }
  });

  router.post('/settings/pix/preview', async (req, res, next) => {
    try {
      const {
        pixKey,
        pixKeyType = 'EMAIL',
        pixMerchantName = 'DOCIE CONFEITARIA',
        pixMerchantCity = 'SAO PAULO',
        amount = 25.0,
      } = req.body || {};

      const preview = await generatePixCharge({
        pixKey,
        keyType: pixKeyType,
        merchantName: pixMerchantName,
        merchantCity: pixMerchantCity,
        amount: Number(amount) || 25.0,
        txid: 'PREVIA01',
        description: 'Previa PIX',
      });
      res.json({ preview });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // --- STORE PROFILE, BRANDING, LOGO & THEME ---
  router.get('/settings/profile', async (_req, res, next) => {
    try {
      const profile = await getPublicStoreProfile(db);
      res.json({ profile });
    } catch (err) {
      next(err);
    }
  });

  router.put('/settings/profile', async (req, res, next) => {
    try {
      const profile = await updateStoreProfile(db, req.body || {});
      res.json({ profile });
    } catch (err) {
      next(err);
    }
  });

  // --- MULTICHANNEL INTEGRATIONS (iFood & Quero Delivery) ---
  router.get('/integrations', async (_req, res, next) => {
    try {
      const data = await listIntegrations(db);
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  router.put('/integrations/:provider', async (req, res, next) => {
    try {
      const integration = await updateIntegration(db, req.params.provider, req.body || {});
      res.json({ integration });
    } catch (err) {
      next(err);
    }
  });

  router.post('/integrations/:provider/sync', async (req, res, next) => {
    try {
      const result = await syncChannelNow(db, req.params.provider, fetcher);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/integrations/:provider/simulate-order', async (req, res, next) => {
    try {
      const result = await simulateSandboxOrder(db, req.params.provider, req.body || {});
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
