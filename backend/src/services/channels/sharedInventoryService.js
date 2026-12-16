import { roundCurrency } from '../couponService.js';

export const INVENTORY_MODES = ['HYBRID', 'PREPARED_ONLY', 'RECIPE_SHARED'];

/**
 * Calculate how many complete units of a menu item can be produced from current ingredient stock.
 * Returns null when the item has no linked recipe ingredients.
 */
export function calculateRecipeAvailableUnits(ingredients = []) {
  if (!Array.isArray(ingredients) || ingredients.length === 0) {
    return null;
  }

  let minUnits = Infinity;
  for (const ing of ingredients) {
    const required = Number(ing.quantity_required);
    if (!Number.isFinite(required) || required <= 0) continue;
    const stockQty = Math.max(0, Number(ing.stock_quantity ?? ing.quantity ?? 0));
    const possible = Math.floor(stockQty / required);
    if (possible < minUnits) {
      minUnits = possible;
    }
  }

  return Number.isFinite(minUnits) ? Math.max(0, minUnits) : null;
}

/**
 * Compute effective availability for both the own storefront and external marketplaces.
 */
export function computeEffectiveAvailability(menuItem, ingredients = []) {
  const mode = INVENTORY_MODES.includes(menuItem?.inventory_mode)
    ? menuItem.inventory_mode
    : 'HYBRID';
  const preparedQty = Math.max(0, Number(menuItem?.prepared_quantity || 0));
  const recipeUnits = calculateRecipeAvailableUnits(ingredients);
  const manuallyAvailable = Boolean(menuItem?.available);

  if (mode === 'PREPARED_ONLY') {
    return {
      mode,
      preparedQty,
      recipeUnits,
      marketplaceUnits: preparedQty,
      storefrontAvailable: manuallyAvailable && preparedQty > 0,
    };
  }

  if (mode === 'RECIPE_SHARED') {
    const units = recipeUnits !== null ? recipeUnits : preparedQty;
    return {
      mode,
      preparedQty,
      recipeUnits,
      marketplaceUnits: units,
      storefrontAvailable: manuallyAvailable && (recipeUnits === null || recipeUnits > 0),
    };
  }

  // HYBRID: marketplaces sell only ready-to-deliver prepared units;
  // own storefront stays available as "Sob encomenda" when ingredients exist.
  return {
    mode: 'HYBRID',
    preparedQty,
    recipeUnits,
    marketplaceUnits: preparedQty,
    storefrontAvailable: manuallyAvailable && (preparedQty > 0 || recipeUnits === null || recipeUnits > 0),
  };
}

/**
 * Apply safety buffer and anti-flapping hysteresis to decide whether a channel item should be active.
 */
export function evaluateChannelAvailability({
  currentPublishedAvailable = true,
  effectiveUnits = 0,
  safetyBuffer = 2,
  resumeMargin = 2,
  manuallyAvailable = true,
}) {
  if (!manuallyAvailable) {
    return {
      shouldBeAvailable: false,
      reason: 'Item pausado manualmente no cardápio Dociê.',
    };
  }

  const buffer = Math.max(0, Number(safetyBuffer) || 0);
  const margin = Math.max(0, Number(resumeMargin) || 0);
  const units = Math.max(0, Number(effectiveUnits) || 0);

  if (units <= buffer) {
    return {
      shouldBeAvailable: false,
      reason: `Saldo compartilhado (${units}) atingiu o limite de segurança (${buffer}).`,
    };
  }

  if (currentPublishedAvailable === false && units < buffer + margin) {
    return {
      shouldBeAvailable: false,
      reason: `Aguardando margem de reativação (${units}/${buffer + margin} un.).`,
    };
  }

  return {
    shouldBeAvailable: true,
    reason: `Saldo disponível (${units} un., acima do buffer ${buffer}).`,
  };
}

/**
 * Compute channel sale price preserving base margin when marketplace commission applies.
 */
export function calculateChannelPrice(basePrice, commissionPct = 0) {
  const base = Number(basePrice || 0);
  const pct = Number(commissionPct || 0);
  if (pct > 0 && pct < 90) {
    return roundCurrency(base / (1 - pct / 100));
  }
  return roundCurrency(base);
}

/**
 * Evaluate affected menu items and enqueue PAUSE / UNPAUSE transitions for enabled channels.
 */
export async function enqueueAvailabilitySyncForMenuItems(client, menuItemIds = [], tenantId = 1) {
  const cleanIds = [...new Set(menuItemIds.map((id) => Number(id)).filter(Boolean))];
  if (cleanIds.length === 0) return [];

  let integrations = [];
  try {
    const res = await client.query(
      `SELECT * FROM channel_integrations
       WHERE enabled = TRUE AND auto_pause_out_of_stock = TRUE AND tenant_id = $1`,
      [tenantId]
    );
    integrations = res.rows || [];
  } catch (err) {
    if (err.code === '42P01') return [];
    throw err;
  }

  if (integrations.length === 0) return [];

  const { rows: menuRows } = await client.query(
    `SELECT * FROM menu_items WHERE id = ANY($1::int[]) AND tenant_id = $2`,
    [cleanIds, tenantId]
  );
  if (menuRows.length === 0) return [];

  const { rows: ingRows } = await client.query(
    `SELECT mii.menu_item_id, mii.quantity_required, si.quantity AS stock_quantity
     FROM menu_item_ingredients mii
     JOIN stock_items si ON si.id = mii.stock_item_id
     WHERE mii.menu_item_id = ANY($1::int[]) AND si.tenant_id = $2`,
    [cleanIds, tenantId]
  );

  const ingByMenu = new Map();
  for (const row of ingRows) {
    if (!ingByMenu.has(row.menu_item_id)) ingByMenu.set(row.menu_item_id, []);
    ingByMenu.get(row.menu_item_id).push(row);
  }

  const integrationIds = integrations.map((i) => i.id);
  const { rows: mappingRows } = await client.query(
    `SELECT * FROM channel_menu_mappings
     WHERE integration_id = ANY($1::int[]) AND menu_item_id = ANY($2::int[])`,
    [integrationIds, cleanIds]
  );

  const mappingMap = new Map();
  for (const m of mappingRows) {
    mappingMap.set(`${m.integration_id}:${m.menu_item_id}`, m);
  }

  const queuedTasks = [];

  for (const item of menuRows) {
    const availability = computeEffectiveAvailability(item, ingByMenu.get(item.id) || []);

    for (const integration of integrations) {
      const mapping = mappingMap.get(`${integration.id}:${item.id}`);
      const prevAvailable = mapping ? Boolean(mapping.last_published_available) : true;
      const evaluation = evaluateChannelAvailability({
        currentPublishedAvailable: prevAvailable,
        effectiveUnits: availability.marketplaceUnits,
        safetyBuffer: integration.safety_buffer,
        resumeMargin: integration.resume_margin,
        manuallyAvailable: item.available,
      });

      const channelPrice = calculateChannelPrice(item.sale_price, integration.commission_pct);

      if (evaluation.shouldBeAvailable !== prevAvailable) {
        const action = evaluation.shouldBeAvailable ? 'UNPAUSE' : 'PAUSE';
        const payload = {
          provider: integration.provider,
          menuItemId: item.id,
          menuItemName: item.name,
          externalItemId: mapping?.external_item_id || null,
          available: evaluation.shouldBeAvailable,
          effectiveUnits: availability.marketplaceUnits,
          safetyBuffer: integration.safety_buffer,
          channelPrice,
          reason: evaluation.reason,
        };

        const { rows: taskRows } = await client.query(
          `INSERT INTO channel_sync_queue (integration_id, menu_item_id, action, payload_json, status, tenant_id)
           VALUES ($1, $2, $3, $4::jsonb, 'PENDING', $5)
           RETURNING *`,
          [integration.id, item.id, action, JSON.stringify(payload), tenantId]
        );
        if (taskRows[0]) queuedTasks.push(taskRows[0]);
      }

      await client.query(
        `INSERT INTO channel_menu_mappings (
          integration_id, menu_item_id, channel_price, last_published_available, sync_status, last_synced_at
        ) VALUES ($1, $2, $3, $4, $5, NOW())
        ON CONFLICT (integration_id, menu_item_id) DO UPDATE
        SET channel_price = EXCLUDED.channel_price,
            last_published_available = EXCLUDED.last_published_available,
            sync_status = CASE
              WHEN channel_menu_mappings.last_published_available <> EXCLUDED.last_published_available
              THEN 'QUEUED'
              ELSE channel_menu_mappings.sync_status
            END,
            last_synced_at = NOW()`,
        [
          integration.id,
          item.id,
          channelPrice,
          evaluation.shouldBeAvailable,
          evaluation.shouldBeAvailable !== prevAvailable ? 'QUEUED' : 'SYNCED',
        ]
      );
    }
  }

  return queuedTasks;
}

/**
 * Recalculate channel availability for every menu item that uses any of the given stock items.
 */
export async function recalculateStockImpact(client, stockItemIds = [], tenantId = 1) {
  const cleanIds = [...new Set(stockItemIds.map((id) => Number(id)).filter(Boolean))];
  if (cleanIds.length === 0) return [];

  const { rows } = await client.query(
    `SELECT DISTINCT mii.menu_item_id
     FROM menu_item_ingredients mii
     JOIN menu_items mi ON mi.id = mii.menu_item_id
     WHERE mii.stock_item_id = ANY($1::int[]) AND mi.tenant_id = $2`,
    [cleanIds, tenantId]
  );

  const menuIds = rows.map((r) => r.menu_item_id);
  return enqueueAvailabilitySyncForMenuItems(client, menuIds, tenantId);
}
