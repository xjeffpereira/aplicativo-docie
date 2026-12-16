import {
  calculatePercentDiffDecimal,
  calculateSuggestedPriceDecimal,
  mulMoneyByQty,
  roundMoney,
  subMoney,
  sumRecipeCost,
} from '../utils/decimal.js';
import { roundCurrency } from './couponService.js';

/**
 * Calculate the production cost of a menu item from its recipe (ingredients in stock).
 */
export async function calculateMenuItemCost(db, menuItemId, tenantId = 1) {
  const { rows } = await db.query(
    `SELECT mii.quantity_required, si.unit_cost
     FROM menu_item_ingredients mii
     JOIN stock_items si ON si.id = mii.stock_item_id
     WHERE mii.menu_item_id = $1 AND si.tenant_id = $2`,
    [menuItemId, tenantId]
  );

  return sumRecipeCost(rows);
}

/**
 * Calculate suggested selling price given production cost and target profit margin (%).
 */
export function calculateSuggestedPrice(cost, targetMarginPct = 60) {
  return calculateSuggestedPriceDecimal(cost, targetMarginPct);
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
  const { isPromotion = false, stockItemName = 'Insumo', minDiffPct = 2, tenantId = 1 } = options;

  const { rows: impactedItems } = await db.query(
    `SELECT mi.*, mii.quantity_required
     FROM menu_items mi
     JOIN menu_item_ingredients mii ON mii.menu_item_id = mi.id
     WHERE mii.stock_item_id = $1 AND mi.tenant_id = $2`,
    [stockItemId, tenantId]
  );

  const createdSuggestions = [];
  const prevUnitCost = roundMoney(previousStockUnitCost);
  const nextUnitCost = roundMoney(newStockUnitCost);

  for (const item of impactedItems) {
    const newCost = await calculateMenuItemCost(db, item.id, tenantId);
    const prevSlice = mulMoneyByQty(prevUnitCost, item.quantity_required);
    const nextSlice = mulMoneyByQty(nextUnitCost, item.quantity_required);
    const previousCost = Math.max(0, subMoney(newCost, subMoney(nextSlice, prevSlice)));

    const currentSalePrice = roundMoney(item.sale_price);
    const suggestedPrice = calculateSuggestedPrice(newCost, Number(item.target_margin_pct));
    if (suggestedPrice <= 0) continue;

    const priceDiff = subMoney(suggestedPrice, currentSalePrice);
    const priceDiffPct =
      currentSalePrice > 0 ? calculatePercentDiffDecimal(priceDiff, currentSalePrice) : 0;

    // Only suggest if the difference is meaningful (>= minDiffPct%) or if stock is in promotion
    if (Math.abs(priceDiffPct) < minDiffPct && !isPromotion) {
      continue;
    }

    let suggestionType = 'MARGIN_ALIGNMENT';
    let reason = '';

    if (newCost > previousCost && suggestedPrice > currentSalePrice) {
      suggestionType = 'COST_INCREASE';
      reason = `Custo de "${stockItemName}" subiu (de R$ ${prevUnitCost.toFixed(2)} para R$ ${nextUnitCost.toFixed(2)}). Ajuste recomendado para preservar margem de ${Number(item.target_margin_pct).toFixed(0)}%.`;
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
       WHERE menu_item_id = $1 AND status = 'PENDING' AND tenant_id = $2`,
      [item.id, tenantId]
    );

    const { rows: inserted } = await db.query(
      `INSERT INTO price_suggestions (
        menu_item_id, trigger_stock_item_id, previous_cost, new_cost,
        current_sale_price, suggested_sale_price, price_diff, price_diff_pct,
        suggestion_type, reason, status, tenant_id
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'PENDING', $11)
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
        tenantId,
      ]
    );

    createdSuggestions.push(inserted[0]);
  }

  return createdSuggestions;
}

/**
 * Scan all menu items and generate suggestions wherever current margin deviates from target margin.
 */
export async function generateAllMarginSuggestions(db, minDiffPct = 3, tenantId = 1) {
  const { rows: items } = await db.query(
    `SELECT * FROM menu_items WHERE tenant_id = $1 ORDER BY id`,
    [tenantId]
  );
  const { rows: allIngredients } = await db.query(
    `SELECT mii.menu_item_id, mii.quantity_required, si.unit_cost
     FROM menu_item_ingredients mii
     JOIN stock_items si ON si.id = mii.stock_item_id
     WHERE si.tenant_id = $1`,
    [tenantId]
  );

  const ingredientsByItem = new Map();
  for (const ing of allIngredients) {
    if (!ingredientsByItem.has(ing.menu_item_id)) {
      ingredientsByItem.set(ing.menu_item_id, []);
    }
    ingredientsByItem.get(ing.menu_item_id).push(ing);
  }

  const created = [];

  for (const item of items) {
    const cost = sumRecipeCost(ingredientsByItem.get(item.id) || []);
    if (cost <= 0) continue;

    const currentSalePrice = roundMoney(item.sale_price);
    const suggestedPrice = calculateSuggestedPrice(cost, Number(item.target_margin_pct));
    const priceDiff = subMoney(suggestedPrice, currentSalePrice);
    const priceDiffPct =
      currentSalePrice > 0 ? calculatePercentDiffDecimal(priceDiff, currentSalePrice) : 0;

    if (Math.abs(priceDiffPct) < minDiffPct) continue;

    const suggestionType = priceDiff > 0 ? 'COST_INCREASE' : 'PROMO_OPPORTUNITY';
    const reason =
      priceDiff > 0
        ? `Custo atual dos insumos (R$ ${cost.toFixed(2)}) está comprimindo a margem alvo de ${Number(item.target_margin_pct).toFixed(0)}%.`
        : `Custo atual dos insumos (R$ ${cost.toFixed(2)}) permite oferta promocional mantendo ${Number(item.target_margin_pct).toFixed(0)}% de margem.`;

    await db.query(
      `UPDATE price_suggestions
       SET status = 'DISMISSED', resolved_at = NOW()
       WHERE menu_item_id = $1 AND status = 'PENDING' AND tenant_id = $2`,
      [item.id, tenantId]
    );

    const { rows } = await db.query(
      `INSERT INTO price_suggestions (
        menu_item_id, trigger_stock_item_id, previous_cost, new_cost,
        current_sale_price, suggested_sale_price, price_diff, price_diff_pct,
        suggestion_type, reason, status, tenant_id
      ) VALUES ($1, NULL, $2, $2, $3, $4, $5, $6, $7, $8, 'PENDING', $9)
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
        tenantId,
      ]
    );
    created.push(rows[0]);
  }

  return created;
}
