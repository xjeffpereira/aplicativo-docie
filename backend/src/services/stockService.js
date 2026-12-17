import { withTransaction } from '../db/pool.js';
import { addQuantity, roundMoney, roundQuantity } from '../utils/decimal.js';
import { normalizeMarketplaces, validateNetworkSourceUrl } from './priceSearchService.js';
import { generateSuggestionsForStockChange } from './pricingSuggestionService.js';

export const ALLOWED_STOCK_UNITS = ['un', 'kg', 'g', 'L', 'ml', 'cx', 'pct', 'dz'];
export const ALLOWED_WEIGHT_UNITS = ['g', 'kg', 'ml', 'L', 'un'];
export const MANUAL_MOVEMENT_TYPES = ['IN', 'OUT', 'LOSS', 'ADJUSTMENT'];
export const MANUAL_MOVEMENT_ORIGINS = ['MANUAL', 'PURCHASE', 'LOSS', 'INVENTORY_AUDIT'];
export const MOVEMENT_ORIGINS = [
  'INITIAL',
  ...MANUAL_MOVEMENT_ORIGINS,
  'ORDER',
  'ORDER_CANCEL',
];

const UNIT_CANONICAL_MAP = new Map(ALLOWED_STOCK_UNITS.map((u) => [u.toLowerCase(), u]));
const WEIGHT_UNIT_CANONICAL_MAP = new Map(ALLOWED_WEIGHT_UNITS.map((u) => [u.toLowerCase(), u]));

export function normalizeWeightUnit(rawUnit, fallbackUnit = 'g') {
  const defaultUnit = WEIGHT_UNIT_CANONICAL_MAP.get(String(fallbackUnit || '').trim().toLowerCase()) || 'g';
  const clean = String(rawUnit || defaultUnit).trim();
  const matched = WEIGHT_UNIT_CANONICAL_MAP.get(clean.toLowerCase());
  if (!matched) {
    const err = new Error(
      `Unidade de peso/medida inválida ("${clean}"). Permitidas: ${ALLOWED_WEIGHT_UNITS.join(', ')}.`
    );
    err.status = 400;
    err.code = 'VALIDATION_ERROR';
    throw err;
  }
  return matched;
}

export function parsePackageWeight(rawWeight, rawUnit, fallbackUnit = 'g') {
  if (rawWeight === undefined || rawWeight === null || String(rawWeight).trim() === '') {
    return { packageWeight: null, packageWeightUnit: null };
  }
  const num = parseFiniteNumber(rawWeight, 'Peso / medida do item');
  const rounded = roundQuantity(num, 3);
  if (rounded <= 0) {
    const err = new Error('Peso / medida do item deve ser maior que zero.');
    err.status = 400;
    err.code = 'VALIDATION_ERROR';
    throw err;
  }
  const safeFallback = ['g', 'kg', 'ml', 'l'].includes(String(fallbackUnit || '').trim().toLowerCase())
    ? fallbackUnit
    : 'g';
  return {
    packageWeight: rounded,
    packageWeightUnit: normalizeWeightUnit(rawUnit, safeFallback),
  };
}

export function normalizeStockUnit(rawUnit) {
  const clean = String(rawUnit || 'un').trim();
  const matched = UNIT_CANONICAL_MAP.get(clean.toLowerCase());
  if (!matched) {
    const err = new Error(
      `Unidade inválida ("${clean}"). Permitidas: ${ALLOWED_STOCK_UNITS.join(', ')}.`
    );
    err.status = 400;
    err.code = 'VALIDATION_ERROR';
    throw err;
  }
  return matched;
}

function parseFiniteNumber(value, fieldLabel) {
  const num = Number(String(value).replace(',', '.'));
  if (!Number.isFinite(num)) {
    const err = new Error(`${fieldLabel} deve ser um número válido.`);
    err.status = 400;
    err.code = 'VALIDATION_ERROR';
    throw err;
  }
  return num;
}

function defaultOriginForMovement(movementType) {
  if (movementType === 'LOSS') return 'LOSS';
  if (movementType === 'ADJUSTMENT') return 'INVENTORY_AUDIT';
  return 'MANUAL';
}

function normalizeOrigin(rawOrigin, movementType) {
  if (!rawOrigin) return defaultOriginForMovement(movementType);
  const upper = String(rawOrigin).trim().toUpperCase();
  if (!MANUAL_MOVEMENT_ORIGINS.includes(upper)) {
    const err = new Error(`Origem de movimentação manual inválida ("${rawOrigin}").`);
    err.status = 400;
    err.code = 'VALIDATION_ERROR';
    throw err;
  }
  return upper;
}

function buildActor(actor = {}) {
  return {
    userId: actor?.id ? Number(actor.id) : null,
    name: String(actor?.name || actor?.email || 'Sistema').trim().slice(0, 120),
  };
}

export async function createStockItem(db, payload = {}, actor = {}, tenantId = 1) {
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
    allowNegativeStock = false,
  } = payload;

  const rawPackageWeight = payload.packageWeight ?? payload.package_weight;
  const rawPackageWeightUnit = payload.packageWeightUnit ?? payload.package_weight_unit;

  if (!name || !String(name).trim()) {
    const err = new Error('Nome do produto de estoque é obrigatório.');
    err.status = 400;
    err.code = 'VALIDATION_ERROR';
    throw err;
  }

  const cleanUnit = normalizeStockUnit(unit);
  const { packageWeight: cleanPackageWeight, packageWeightUnit: cleanPackageWeightUnit } =
    parsePackageWeight(rawPackageWeight, rawPackageWeightUnit, cleanUnit);
  const cleanQty = roundQuantity(parseFiniteNumber(quantity, 'Quantidade inicial'), 3);
  const cleanMinQty = roundQuantity(parseFiniteNumber(minQuantity, 'Estoque mínimo'), 3);
  const cleanUnitCostNum = parseFiniteNumber(unitCost, 'Custo unitário');

  if (cleanMinQty < 0) {
    const err = new Error('Estoque mínimo não pode ser negativo.');
    err.status = 400;
    err.code = 'VALIDATION_ERROR';
    throw err;
  }
  if (cleanUnitCostNum < 0) {
    const err = new Error('Custo unitário não pode ser negativo.');
    err.status = 400;
    err.code = 'VALIDATION_ERROR';
    throw err;
  }
  if (cleanQty < 0 && !allowNegativeStock) {
    const err = new Error('Quantidade inicial não pode ser negativa.');
    err.status = 400;
    err.code = 'VALIDATION_ERROR';
    throw err;
  }

  const cleanUnitCost = roundMoney(cleanUnitCostNum);
  const cleanRefCost =
    referenceCost !== undefined && referenceCost !== null && referenceCost !== ''
      ? roundMoney(Math.max(0, parseFiniteNumber(referenceCost, 'Custo de referência')))
      : cleanUnitCost;
  const marketplacesCsv = normalizeMarketplaces(networkMarketplaces).join(',');
  const cleanSourceUrl = validateNetworkSourceUrl(networkSourceUrl);
  const cleanActor = buildActor(actor);

  return withTransaction(db, async (client) => {
    const { rows } = await client.query(
      `INSERT INTO stock_items (
        name, sku, category, unit, quantity, min_quantity, unit_cost,
        reference_cost, network_search_query, network_source_url, network_marketplaces, auto_search_enabled, tenant_id, allow_negative_stock,
        package_weight, package_weight_unit
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
      RETURNING *`,
      [
        String(name).trim(),
        sku?.trim() || null,
        String(category || 'Ingredientes').trim() || 'Ingredientes',
        cleanUnit,
        cleanQty,
        cleanMinQty,
        cleanUnitCost,
        cleanRefCost,
        networkSearchQuery?.trim() || String(name).trim(),
        cleanSourceUrl,
        marketplacesCsv,
        Boolean(autoSearchEnabled),
        tenantId,
        Boolean(allowNegativeStock),
        cleanPackageWeight,
        cleanPackageWeightUnit,
      ]
    );

    const created = rows[0];
    if (cleanQty !== 0) {
      const initialType = cleanQty < 0 ? 'ADJUSTMENT' : 'IN';
      await client.query(
        `INSERT INTO stock_movements (
          stock_item_id, movement_type, quantity_delta, unit_cost_snapshot,
          reason, origin, actor_user_id, actor_name, balance_before, balance_after, tenant_id
        ) VALUES ($1, $2, $3, $4, $5, 'INITIAL', $6, $7, 0, $8, $9)`,
        [
          created.id,
          initialType,
          cleanQty,
          cleanUnitCost,
          'Cadastro inicial no estoque',
          cleanActor.userId,
          cleanActor.name,
          cleanQty,
          tenantId,
        ]
      );
    }

    return created;
  });
}

export async function updateStockItem(db, id, payload = {}, actor = {}, tenantId = 1) {
  const cleanActor = buildActor(actor);

  const { updatedItem, previousCost, nextCost, quantityChanged } = await withTransaction(
    db,
    async (client) => {
    const { rows: existingRows } = await client.query(
      `SELECT * FROM stock_items WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
      [id, tenantId]
    );
    if (existingRows.length === 0) {
      const err = new Error('Item de estoque não encontrado.');
      err.status = 404;
      throw err;
    }
    const existing = existingRows[0];
    if (existing.active === false) {
      const err = new Error('Insumo arquivado não pode ser editado.');
      err.status = 409;
      err.code = 'ARCHIVED_STOCK_ITEM';
      throw err;
    }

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
      allowNegativeStock = existing.allow_negative_stock ?? false,
      reason,
    } = payload;

    if (!String(name || '').trim()) {
      const err = new Error('Nome do produto de estoque é obrigatório.');
      err.status = 400;
      throw err;
    }

    const cleanUnit = normalizeStockUnit(unit);
    const rawPackageWeight =
      'packageWeight' in payload
        ? payload.packageWeight
        : 'package_weight' in payload
        ? payload.package_weight
        : existing.package_weight;
    const rawPackageWeightUnit =
      'packageWeightUnit' in payload
        ? payload.packageWeightUnit
        : 'package_weight_unit' in payload
        ? payload.package_weight_unit
        : existing.package_weight_unit;
    const { packageWeight: cleanPackageWeight, packageWeightUnit: cleanPackageWeightUnit } =
      parsePackageWeight(rawPackageWeight, rawPackageWeightUnit, cleanUnit);

    const prevQty = roundQuantity(existing.quantity, 3);
    const nextQty = roundQuantity(parseFiniteNumber(quantity, 'Quantidade'), 3);
    const cleanMinQty = roundQuantity(parseFiniteNumber(minQuantity, 'Estoque mínimo'), 3);
    const rawUnitCost = parseFiniteNumber(unitCost, 'Custo unitário');

    if (cleanMinQty < 0 || rawUnitCost < 0) {
      const err = new Error('Estoque mínimo e custo unitário não podem ser negativos.');
      err.status = 400;
      throw err;
    }

    if (nextQty < 0 && !allowNegativeStock) {
      const err = new Error(
        `Saldo negativo não permitido para "${existing.name}" (mínimo permitido: 0 ${cleanUnit}).`
      );
      err.status = 409;
      err.code = 'INSUFFICIENT_STOCK';
      throw err;
    }

    const prevCost = roundMoney(existing.unit_cost);
    const nextUnitCost = roundMoney(rawUnitCost);
    const cleanRefCost =
      referenceCost !== null && referenceCost !== '' && referenceCost !== undefined
        ? roundMoney(Math.max(0, parseFiniteNumber(referenceCost, 'Custo de referência')))
        : null;
    const marketplacesCsv = normalizeMarketplaces(networkMarketplaces).join(',');
    const cleanSourceUrl = validateNetworkSourceUrl(networkSourceUrl);

    const { rows: updated } = await client.query(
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
           allow_negative_stock = $13,
           package_weight = $14,
           package_weight_unit = $15,
           updated_at = NOW()
       WHERE id = $16 AND tenant_id = $17
       RETURNING *`,
      [
        String(name).trim(),
        sku?.trim() || null,
        String(category || 'Ingredientes').trim(),
        cleanUnit,
        nextQty,
        cleanMinQty,
        nextUnitCost,
        cleanRefCost,
        networkSearchQuery?.trim() || null,
        cleanSourceUrl,
        marketplacesCsv,
        Boolean(autoSearchEnabled),
        Boolean(allowNegativeStock),
        cleanPackageWeight,
        cleanPackageWeightUnit,
        id,
        tenantId,
      ]
    );

    const deltaQty = roundQuantity(addQuantity(nextQty, -prevQty, 3), 3);
    if (deltaQty !== 0) {
      await client.query(
        `INSERT INTO stock_movements (
          stock_item_id, movement_type, quantity_delta, unit_cost_snapshot,
          reason, origin, actor_user_id, actor_name, balance_before, balance_after, tenant_id
        ) VALUES ($1, 'ADJUSTMENT', $2, $3, $4, 'INVENTORY_AUDIT', $5, $6, $7, $8, $9)`,
        [
          id,
          deltaQty,
          nextUnitCost,
          reason?.trim() || 'Ajuste direto na edição do insumo',
          cleanActor.userId,
          cleanActor.name,
          prevQty,
          nextQty,
          tenantId,
        ]
      );
    }

    return {
      updatedItem: updated[0],
      previousCost: prevCost,
      nextCost: nextUnitCost,
      quantityChanged: deltaQty !== 0,
    };
  });

  let suggestions = [];
  if (nextCost !== previousCost) {
    suggestions = await generateSuggestionsForStockChange(db, id, previousCost, nextCost, {
      isPromotion: nextCost < previousCost,
      stockItemName: updatedItem.name,
      tenantId,
    });
  }

  return { item: updatedItem, suggestions, quantityChanged };
}

export async function recordStockMovement(db, stockItemId, payload = {}, actor = {}, tenantId = 1) {
  const { movementType = 'IN', quantity, reason, origin } = payload;
  const cleanType = String(movementType || '').trim().toUpperCase();

  if (!MANUAL_MOVEMENT_TYPES.includes(cleanType)) {
    const err = new Error(
      `Tipo de movimentação inválido ("${movementType}"). Use: ${MANUAL_MOVEMENT_TYPES.join(', ')}.`
    );
    err.status = 400;
    err.code = 'VALIDATION_ERROR';
    throw err;
  }

  const parsedQty = parseFiniteNumber(quantity, 'Quantidade');
  const cleanQty = roundQuantity(parsedQty, 3);
  if (cleanQty === 0) {
    const err = new Error('Informe uma quantidade válida diferente de zero.');
    err.status = 400;
    err.code = 'VALIDATION_ERROR';
    throw err;
  }

  const cleanReason = String(reason || '').trim();
  if ((cleanType === 'LOSS' || cleanType === 'ADJUSTMENT') && cleanReason.length < 3) {
    const err = new Error(
      `Informe o motivo (${cleanType === 'LOSS' ? 'perda/quebra' : 'ajuste de inventário'}) com pelo menos 3 caracteres.`
    );
    err.status = 400;
    err.code = 'VALIDATION_ERROR';
    throw err;
  }

  const cleanOrigin = normalizeOrigin(origin, cleanType);
  const delta =
    cleanType === 'OUT' || cleanType === 'LOSS'
      ? -Math.abs(cleanQty)
      : cleanType === 'IN'
      ? Math.abs(cleanQty)
      : cleanQty;
  const cleanActor = buildActor(actor);

  return withTransaction(db, async (client) => {
    const { rows: lockedRows } = await client.query(
      `SELECT * FROM stock_items WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
      [stockItemId, tenantId]
    );
    if (lockedRows.length === 0 || lockedRows[0].active === false) {
      const err = new Error('Item de estoque não encontrado ou arquivado.');
      err.status = 404;
      throw err;
    }

    const currentItem = lockedRows[0];
    const balanceBefore = roundQuantity(currentItem.quantity, 3);
    const balanceAfter = roundQuantity(addQuantity(balanceBefore, delta, 3), 3);

    if (balanceAfter < 0 && !currentItem.allow_negative_stock) {
      const err = new Error(
        `Saldo insuficiente para "${currentItem.name}". Disponível: ${balanceBefore} ${currentItem.unit}.`
      );
      err.status = 409;
      err.code = 'INSUFFICIENT_STOCK';
      throw err;
    }

    const { rows: updatedRows } = await client.query(
      `UPDATE stock_items
       SET quantity = $1, updated_at = NOW()
       WHERE id = $2 AND tenant_id = $3
       RETURNING *`,
      [balanceAfter, stockItemId, tenantId]
    );

    const { rows: movementRows } = await client.query(
      `INSERT INTO stock_movements (
        stock_item_id, movement_type, quantity_delta, unit_cost_snapshot,
        reason, origin, actor_user_id, actor_name, balance_before, balance_after, tenant_id
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
      RETURNING *`,
      [
        stockItemId,
        cleanType,
        delta,
        roundMoney(updatedRows[0].unit_cost),
        cleanReason ||
          (cleanType === 'IN'
            ? 'Entrada manual de estoque'
            : cleanType === 'OUT'
            ? 'Saída manual de estoque'
            : cleanReason),
        cleanOrigin,
        cleanActor.userId,
        cleanActor.name,
        balanceBefore,
        balanceAfter,
        tenantId,
      ]
    );

    return { item: updatedRows[0], movement: movementRows[0] };
  });
}

export async function archiveOrDeleteStockItem(db, id, tenantId = 1) {
  return withTransaction(db, async (client) => {
    const { rows: existing } = await client.query(
      `SELECT id, name, active FROM stock_items WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
      [id, tenantId]
    );
    if (existing.length === 0) {
      const err = new Error('Item de estoque não encontrado.');
      err.status = 404;
      throw err;
    }

    const { rows: recipeLinks } = await client.query(
      `SELECT menu_item_id FROM menu_item_ingredients WHERE stock_item_id = $1 LIMIT 1`,
      [id]
    );
    if (recipeLinks.length > 0) {
      const err = new Error(
        'Este insumo está vinculado à ficha técnica de produtos do cardápio. Remova-o das receitas antes de excluir.'
      );
      err.status = 409;
      throw err;
    }

    const { rows: historyCount } = await client.query(
      `SELECT COUNT(*)::int AS count FROM stock_movements WHERE stock_item_id = $1 AND tenant_id = $2`,
      [id, tenantId]
    );
    const hasHistory = Number(historyCount[0]?.count || 0) > 0;

    if (hasHistory) {
      await client.query(
        `UPDATE stock_items
         SET active = FALSE, archived_at = NOW(), updated_at = NOW()
         WHERE id = $1 AND tenant_id = $2`,
        [id, tenantId]
      );
      return { deleted: true, archived: true };
    }

    await client.query(
      `DELETE FROM stock_items WHERE id = $1 AND tenant_id = $2 RETURNING id`,
      [id, tenantId]
    );
    return { deleted: true, archived: false };
  });
}

export async function listStockMovements(db, filters = {}, tenantId = 1) {
  const { stockItemId, movementType, origin, limit = 50, offset = 0 } = filters;
  const cleanLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const cleanOffset = Math.max(Number(offset) || 0, 0);

  const params = [tenantId];
  const conditions = ['sm.tenant_id = $1'];

  if (stockItemId !== undefined && stockItemId !== null && stockItemId !== '') {
    const parsedStockId = Number(stockItemId);
    if (!Number.isInteger(parsedStockId) || parsedStockId <= 0) {
      const err = new Error('ID do insumo inválido.');
      err.status = 400;
      err.code = 'VALIDATION_ERROR';
      throw err;
    }
    params.push(parsedStockId);
    conditions.push(`sm.stock_item_id = $${params.length}`);
  }
  if (movementType && movementType !== 'ALL') {
    params.push(String(movementType).toUpperCase());
    conditions.push(`sm.movement_type = $${params.length}`);
  }
  if (origin && origin !== 'ALL') {
    params.push(String(origin).toUpperCase());
    conditions.push(`sm.origin = $${params.length}`);
  }

  const whereClause = `WHERE ${conditions.join(' AND ')}`;
  const limitParam = `$${params.length + 1}`;
  const offsetParam = `$${params.length + 2}`;

  const { rows } = await db.query(
    `SELECT sm.*, si.name AS stock_item_name, si.unit AS stock_item_unit, si.active AS stock_item_active
     FROM stock_movements sm
     JOIN stock_items si ON si.id = sm.stock_item_id AND si.tenant_id = sm.tenant_id
     ${whereClause}
     ORDER BY sm.created_at DESC, sm.id DESC
     LIMIT ${limitParam} OFFSET ${offsetParam}`,
    [...params, cleanLimit, cleanOffset]
  );

  return {
    movements: rows,
    pagination: { limit: cleanLimit, offset: cleanOffset, count: rows.length },
  };
}

export async function getLowStockAlerts(db, tenantId = 1) {
  const { rows } = await db.query(
    `SELECT id, name, sku, category, unit, quantity, min_quantity, unit_cost, allow_negative_stock
     FROM stock_items
     WHERE tenant_id = $1 AND COALESCE(active, TRUE) = TRUE AND quantity <= min_quantity
     ORDER BY (quantity <= 0) DESC, (min_quantity - quantity) DESC, name ASC`,
    [tenantId]
  );

  const alerts = rows.map((row) => {
    const qty = roundQuantity(row.quantity, 3);
    const minQty = roundQuantity(row.min_quantity, 3);
    const deficit = roundQuantity(Math.max(0, addQuantity(minQty, -qty, 3)), 3);
    return {
      ...row,
      quantity: qty,
      min_quantity: minQty,
      deficit,
      severity: qty <= 0 ? 'OUT_OF_STOCK' : 'LOW_STOCK',
    };
  });

  return {
    alerts,
    count: alerts.length,
    outOfStockCount: alerts.filter((a) => a.severity === 'OUT_OF_STOCK').length,
  };
}
