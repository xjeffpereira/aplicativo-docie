import { roundCurrency } from './couponService.js';

/**
 * Calculate the production cost of a menu item from its recipe (ingredients in stock).
 */
export async function calculateMenuItemCost(db, menuItemId) {
  const { rows } = await db.query(
    `SELECT mii.quantity_required, si.unit_cost
     FROM menu_item_ingredients mii
     JOIN stock_items si ON si.id = mii.stock_item_id
     WHERE mii.menu_item_id = $1`,
    [menuItemId]
  );

  const totalCost = rows.reduce(
    (sum, row) => sum + Number(row.quantity_required) * Number(row.unit_cost),
    0
  );
  return roundCurrency(totalCost);
}

/**
 * Calculate suggested selling price given production cost and target profit margin (%).
 * Margin formula: sale_price = cost / (1 - target_margin_pct / 100).
 * Falls back to markup if margin >= 95% to prevent division near zero.
 */
export function calculateSuggestedPrice(cost, targetMarginPct = 60) {
  const cleanCost = Number(cost);
  if (cleanCost <= 0) return 0;
  const margin = Math.min(Math.max(Number(targetMarginPct) || 60, 5), 90);
  const rawPrice = cleanCost / (1 - margin / 100);
  // Round nicely to .90 or nearest 0.10 for practical menu pricing, or keep 2 decimals
  return roundCurrency(rawPrice);
}

/**
 * Recompute costs for all menu items using a given stock item and generate price suggestions
 * when the cost change shifts the price or a promotion creates an opportunity.
 */
export async function generateSuggestionsForStockChange(
  db,
  stockItemId,
  previousStockUnitCost,
  newStockUnitCost,
  options = {}
) {
  const { isPromotion = false, stockItemName = 'Insumo', minDiffPct = 2 } = options;

  const { rows: impactedItems } = await db.query(
    `SELECT mi.*, mii.quantity_required
     FROM menu_items mi
     JOIN menu_item_ingredients mii ON mii.menu_item_id = mi.id
     WHERE mii.stock_item_id = $1`,
    [stockItemId]
  );

  const createdSuggestions = [];
  const stockDeltaPerUnit = Number(newStockUnitCost) - Number(previousStockUnitCost);

  for (const item of impactedItems) {
    const newCost = await calculateMenuItemCost(db, item.id);
    const qtyUsed = Number(item.quantity_required);
    const previousCost = roundCurrency(Math.max(0, newCost - stockDeltaPerUnit * qtyUsed));

    const currentSalePrice = Number(item.sale_price);
    const suggestedPrice = calculateSuggestedPrice(newCost, Number(item.target_margin_pct));
    if (suggestedPrice <= 0) continue;

    const priceDiff = roundCurrency(suggestedPrice - currentSalePrice);
    const priceDiffPct =
      currentSalePrice > 0 ? roundCurrency((priceDiff / currentSalePrice) * 100) : 0;

    // Only suggest if the difference is meaningful (>= minDiffPct%) or if stock is in promotion
    if (Math.abs(priceDiffPct) < minDiffPct && !isPromotion) {
      continue;
    }

    let suggestionType = 'MARGIN_ALIGNMENT';
    let reason = '';

    if (newCost > previousCost && suggestedPrice > currentSalePrice) {
      suggestionType = 'COST_INCREASE';
      reason = `Custo de "${stockItemName}" subiu (de R$ ${Number(previousStockUnitCost).toFixed(2)} para R$ ${Number(newStockUnitCost).toFixed(2)}). Ajuste recomendado para preservar margem de ${Number(item.target_margin_pct).toFixed(0)}%.`;
    } else if (isPromotion || newCost < previousCost) {
      suggestionType = 'PROMO_OPPORTUNITY';
      if (suggestedPrice < currentSalePrice) {
        reason = `Promoção/queda no insumo "${stockItemName}" reduziu o custo do item para R$ ${newCost.toFixed(2)}. Você pode reduzir o preço para atrair pedidos mantendo ${Number(item.target_margin_pct).toFixed(0)}% de margem.`;
      } else {
        reason = `Insumo "${stockItemName}" está em promoção (custo atual R$ ${newCost.toFixed(2)}), mas o preço atual ainda está abaixo da margem alvo de ${Number(item.target_margin_pct).toFixed(0)}%.`;
      }
    } else {
      reason = `Atualização de custo para R$ ${newCost.toFixed(2)} indica ajuste para manter margem alvo de ${Number(item.target_margin_pct).toFixed(0)}%.`;
    }

    // Supersede older pending suggestions for the same menu item so the queue stays clean
    await db.query(
      `UPDATE price_suggestions
       SET status = 'DISMISSED', resolved_at = NOW()
       WHERE menu_item_id = $1 AND status = 'PENDING'`,
      [item.id]
    );

    const { rows: inserted } = await db.query(
      `INSERT INTO price_suggestions (
        menu_item_id, trigger_stock_item_id, previous_cost, new_cost,
        current_sale_price, suggested_sale_price, price_diff, price_diff_pct,
        suggestion_type, reason, status
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'PENDING')
      RETURNING *`,
      [
        item.id,
        stockItemId,
        previousCost,
        newCost,
        currentSalePrice,
        suggestedPrice,
        priceDiff,
        priceDiffPct,
        suggestionType,
        reason,
      ]
    );

    createdSuggestions.push(inserted[0]);
  }

  return createdSuggestions;
}

/**
 * Scan all menu items and generate suggestions wherever current margin deviates from target margin.
 */
export async function generateAllMarginSuggestions(db, minDiffPct = 3) {
  const { rows: items } = await db.query(`SELECT * FROM menu_items ORDER BY id`);
  const created = [];

  for (const item of items) {
    const cost = await calculateMenuItemCost(db, item.id);
    if (cost <= 0) continue;

    const currentSalePrice = Number(item.sale_price);
    const suggestedPrice = calculateSuggestedPrice(cost, Number(item.target_margin_pct));
    const priceDiff = roundCurrency(suggestedPrice - currentSalePrice);
    const priceDiffPct =
      currentSalePrice > 0 ? roundCurrency((priceDiff / currentSalePrice) * 100) : 0;

    if (Math.abs(priceDiffPct) < minDiffPct) continue;

    const suggestionType = priceDiff > 0 ? 'COST_INCREASE' : 'PROMO_OPPORTUNITY';
    const reason =
      priceDiff > 0
        ? `Custo atual dos insumos (R$ ${cost.toFixed(2)}) está comprimindo a margem alvo de ${Number(item.target_margin_pct).toFixed(0)}%.`
        : `Custo atual dos insumos (R$ ${cost.toFixed(2)}) permite oferta promocional mantendo ${Number(item.target_margin_pct).toFixed(0)}% de margem.`;

    await db.query(
      `UPDATE price_suggestions
       SET status = 'DISMISSED', resolved_at = NOW()
       WHERE menu_item_id = $1 AND status = 'PENDING'`,
      [item.id]
    );

    const { rows } = await db.query(
      `INSERT INTO price_suggestions (
        menu_item_id, trigger_stock_item_id, previous_cost, new_cost,
        current_sale_price, suggested_sale_price, price_diff, price_diff_pct,
        suggestion_type, reason, status
      ) VALUES ($1, NULL, $2, $2, $3, $4, $5, $6, $7, $8, 'PENDING')
      RETURNING *`,
      [
        item.id,
        cost,
        currentSalePrice,
        suggestedPrice,
        priceDiff,
        priceDiffPct,
        suggestionType,
        reason,
      ]
    );
    created.push(rows[0]);
  }

  return created;
}
