import { withTransaction } from '../db/pool.js';
import {
  calculateMarginPctDecimal,
  calculateSuggestedPriceDecimal,
  mulMoneyByQty,
  roundMoney,
  sumRecipeCost,
} from '../utils/decimal.js';

export function slugifyCategory(name) {
  const normalized = String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return (normalized || 'categoria').slice(0, 90);
}

export async function listCategories(db, tenantId = 1, { onlyActive = false } = {}) {
  const { rows } = await db.query(
    `SELECT c.*,
            (
              SELECT COUNT(*)::int
              FROM menu_items mi
              WHERE mi.tenant_id = c.tenant_id
                AND (mi.category_id = c.id OR (mi.category_id IS NULL AND LOWER(TRIM(mi.category)) = LOWER(c.name)))
            ) AS items_count
     FROM menu_categories c
     WHERE c.tenant_id = $1 ${onlyActive ? 'AND c.active = TRUE' : ''}
     ORDER BY c.sort_order ASC, c.name ASC`,
    [tenantId]
  );
  return rows;
}

export async function ensureCategory(client, categoryName, tenantId = 1) {
  const cleanName = String(categoryName || 'Doces').trim() || 'Doces';
  const { rows: existing } = await client.query(
    `SELECT * FROM menu_categories WHERE tenant_id = $1 AND LOWER(name) = LOWER($2) LIMIT 1`,
    [tenantId, cleanName]
  );
  if (existing.length > 0) return existing[0];

  const baseSlug = slugifyCategory(cleanName);
  let candidateSlug = baseSlug;
  let suffix = 2;
  while (true) {
    const { rows: slugConflict } = await client.query(
      `SELECT id FROM menu_categories WHERE tenant_id = $1 AND slug = $2 LIMIT 1`,
      [tenantId, candidateSlug]
    );
    if (slugConflict.length === 0) break;
    candidateSlug = `${baseSlug.slice(0, 82)}-${suffix++}`;
  }

  const { rows: created } = await client.query(
    `INSERT INTO menu_categories (tenant_id, name, slug, sort_order, active)
     VALUES ($1, $2, $3, 0, TRUE)
     ON CONFLICT (tenant_id, name) DO UPDATE SET updated_at = NOW()
     RETURNING *`,
    [tenantId, cleanName, candidateSlug]
  );
  return created[0];
}

export async function createCategory(db, payload = {}, tenantId = 1) {
  const { name, description = null, sortOrder = 0, active = true } = payload;
  const cleanName = String(name || '').trim();
  if (!cleanName) {
    const err = new Error('Nome da categoria é obrigatório.');
    err.status = 400;
    err.code = 'VALIDATION_ERROR';
    throw err;
  }

  const baseSlug = slugifyCategory(cleanName);
  const { rows: dup } = await db.query(
    `SELECT id FROM menu_categories WHERE tenant_id = $1 AND LOWER(name) = LOWER($2) LIMIT 1`,
    [tenantId, cleanName]
  );
  if (dup.length > 0) {
    const err = new Error('Já existe uma categoria com este nome.');
    err.status = 409;
    throw err;
  }

  let candidateSlug = baseSlug;
  let suffix = 2;
  while (true) {
    const { rows: slugExists } = await db.query(
      `SELECT id FROM menu_categories WHERE tenant_id = $1 AND slug = $2 LIMIT 1`,
      [tenantId, candidateSlug]
    );
    if (slugExists.length === 0) break;
    candidateSlug = `${baseSlug.slice(0, 82)}-${suffix++}`;
  }

  const { rows } = await db.query(
    `INSERT INTO menu_categories (tenant_id, name, slug, description, sort_order, active)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING *`,
    [
      tenantId,
      cleanName,
      candidateSlug,
      description?.trim() || null,
      Math.round(Number(sortOrder) || 0),
      Boolean(active),
    ]
  );
  return rows[0];
}

export async function updateCategory(db, id, payload = {}, tenantId = 1) {
  return withTransaction(db, async (client) => {
    const { rows: existingRows } = await client.query(
      `SELECT * FROM menu_categories WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
      [id, tenantId]
    );
    if (existingRows.length === 0) {
      const err = new Error('Categoria não encontrada.');
      err.status = 404;
      throw err;
    }
    const existing = existingRows[0];
    const cleanName =
      payload.name !== undefined ? String(payload.name).trim() : existing.name;
    if (!cleanName) {
      const err = new Error('Nome da categoria é obrigatório.');
      err.status = 400;
      throw err;
    }

    const { rows: dup } = await client.query(
      `SELECT id FROM menu_categories WHERE tenant_id = $1 AND LOWER(name) = LOWER($2) AND id <> $3 LIMIT 1`,
      [tenantId, cleanName, id]
    );
    if (dup.length > 0) {
      const err = new Error('Já existe outra categoria com este nome.');
      err.status = 409;
      throw err;
    }

    let nextSlug = existing.slug;
    if (cleanName !== existing.name) {
      const baseSlug = slugifyCategory(cleanName);
      nextSlug = baseSlug;
      let suffix = 2;
      while (true) {
        const { rows: slugExists } = await client.query(
          `SELECT id FROM menu_categories WHERE tenant_id = $1 AND slug = $2 AND id <> $3 LIMIT 1`,
          [tenantId, nextSlug, id]
        );
        if (slugExists.length === 0) break;
        nextSlug = `${baseSlug.slice(0, 82)}-${suffix++}`;
      }
    }

    const nextDesc =
      payload.description !== undefined
        ? payload.description?.trim() || null
        : existing.description;
    const nextSort =
      payload.sortOrder !== undefined
        ? Math.round(Number(payload.sortOrder) || 0)
        : existing.sort_order;
    const nextActive =
      payload.active !== undefined ? Boolean(payload.active) : existing.active;

    const { rows: updated } = await client.query(
      `UPDATE menu_categories
       SET name = $1, slug = $2, description = $3, sort_order = $4, active = $5, updated_at = NOW()
       WHERE id = $6 AND tenant_id = $7
       RETURNING *`,
      [cleanName, nextSlug, nextDesc, nextSort, nextActive, id, tenantId]
    );

    if (cleanName !== existing.name) {
      await client.query(
        `UPDATE menu_items
         SET category = $1, category_id = $2, updated_at = NOW()
         WHERE tenant_id = $3
           AND (category_id = $2 OR (category_id IS NULL AND LOWER(TRIM(category)) = LOWER($4)))`,
        [cleanName, id, tenantId, existing.name]
      );
    }

    return updated[0];
  });
}

export async function deleteCategory(db, id, tenantId = 1) {
  return withTransaction(db, async (client) => {
    const { rows: existing } = await client.query(
      `SELECT * FROM menu_categories WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
      [id, tenantId]
    );
    if (existing.length === 0) {
      const err = new Error('Categoria não encontrada.');
      err.status = 404;
      throw err;
    }

    const cat = existing[0];
    const { rows: linked } = await client.query(
      `SELECT id FROM menu_items
       WHERE tenant_id = $1
         AND (category_id = $2 OR (category_id IS NULL AND LOWER(TRIM(category)) = LOWER($3)))
       LIMIT 1`,
      [tenantId, id, cat.name]
    );
    if (linked.length > 0) {
      const err = new Error(
        'Não é possível excluir categoria vinculada a produtos do cardápio. Mova os produtos ou desative a categoria.'
      );
      err.status = 409;
      throw err;
    }

    await client.query(
      `DELETE FROM menu_categories WHERE id = $1 AND tenant_id = $2`,
      [id, tenantId]
    );
    return { deleted: true };
  });
}

export function validateAndNormalizeOptionGroups(optionGroups = []) {
  if (!Array.isArray(optionGroups)) {
    const err = new Error('Grupos de adicionais devem ser uma lista.');
    err.status = 400;
    err.code = 'VALIDATION_ERROR';
    throw err;
  }

  return optionGroups.map((group, gIdx) => {
    const name = String(group?.name || '').trim();
    if (!name) {
      const err = new Error('Nome do grupo de opções é obrigatório.');
      err.status = 400;
      err.code = 'VALIDATION_ERROR';
      throw err;
    }

    const required = Boolean(group?.required);
    const minSelect = Math.max(
      0,
      Math.round(Number(group?.minSelect ?? group?.min_select ?? (required ? 1 : 0)))
    );
    const maxSelect = Math.max(
      1,
      Math.round(Number(group?.maxSelect ?? group?.max_select ?? 1))
    );

    if (minSelect > maxSelect) {
      const err = new Error(
        `Grupo "${name}": seleção mínima (${minSelect}) não pode ser maior que a máxima (${maxSelect}).`
      );
      err.status = 400;
      err.code = 'VALIDATION_ERROR';
      throw err;
    }

    const rawItems = Array.isArray(group?.items) ? group.items : [];
    const items = rawItems.map((opt, oIdx) => {
      const optName = String(opt?.name || '').trim();
      if (!optName) {
        const err = new Error(`Grupo "${name}": informe o nome de todas as opções.`);
        err.status = 400;
        err.code = 'VALIDATION_ERROR';
        throw err;
      }
      const rawPrice = Number(String(opt?.priceDelta ?? opt?.price_delta ?? 0).replace(',', '.'));
      if (!Number.isFinite(rawPrice) || rawPrice < 0) {
        const err = new Error(`Opção "${optName}" possui valor adicional inválido.`);
        err.status = 400;
        err.code = 'VALIDATION_ERROR';
        throw err;
      }
      return {
        name: optName,
        priceDelta: roundMoney(rawPrice),
        available: opt?.available !== undefined ? Boolean(opt.available) : true,
        sortOrder: Number.isFinite(Number(opt?.sortOrder ?? opt?.sort_order))
          ? Math.round(Number(opt.sortOrder ?? opt.sort_order))
          : oIdx,
      };
    });

    return {
      name,
      description: group?.description?.trim() || null,
      required,
      minSelect,
      maxSelect,
      sortOrder: Number.isFinite(Number(group?.sortOrder ?? group?.sort_order))
        ? Math.round(Number(group.sortOrder ?? group.sort_order))
        : gIdx,
      active: group?.active !== undefined ? Boolean(group.active) : true,
      items,
    };
  });
}

export async function getOptionGroupsByMenuItemIds(db, menuItemIds = [], tenantId = 1, { onlyActive = false } = {}) {
  const result = new Map();
  if (!Array.isArray(menuItemIds) || menuItemIds.length === 0) return result;

  const { rows: groups } = await db.query(
    `SELECT * FROM menu_option_groups
     WHERE menu_item_id = ANY($1::int[]) AND tenant_id = $2 ${onlyActive ? 'AND active = TRUE' : ''}
     ORDER BY sort_order ASC, id ASC`,
    [menuItemIds, tenantId]
  );
  if (groups.length === 0) return result;

  const groupIds = groups.map((g) => g.id);
  const { rows: items } = await db.query(
    `SELECT * FROM menu_option_items
     WHERE option_group_id = ANY($1::int[]) AND tenant_id = $2 ${onlyActive ? 'AND available = TRUE' : ''}
     ORDER BY sort_order ASC, id ASC`,
    [groupIds, tenantId]
  );

  const itemsByGroup = new Map();
  for (const item of items) {
    if (!itemsByGroup.has(item.option_group_id)) itemsByGroup.set(item.option_group_id, []);
    itemsByGroup.get(item.option_group_id).push({
      id: item.id,
      option_group_id: item.option_group_id,
      name: item.name,
      price_delta: roundMoney(item.price_delta),
      available: Boolean(item.available),
      sort_order: item.sort_order,
    });
  }

  for (const group of groups) {
    if (!result.has(group.menu_item_id)) result.set(group.menu_item_id, []);
    result.get(group.menu_item_id).push({
      id: group.id,
      menu_item_id: group.menu_item_id,
      name: group.name,
      description: group.description,
      required: Boolean(group.required),
      min_select: group.min_select,
      max_select: group.max_select,
      sort_order: group.sort_order,
      active: Boolean(group.active),
      items: itemsByGroup.get(group.id) || [],
    });
  }

  return result;
}

export async function replaceMenuOptionGroups(client, menuItemId, optionGroups, tenantId = 1) {
  const normalized = validateAndNormalizeOptionGroups(optionGroups);
  await client.query(
    `DELETE FROM menu_option_groups WHERE menu_item_id = $1 AND tenant_id = $2`,
    [menuItemId, tenantId]
  );

  const createdGroups = [];
  for (const group of normalized) {
    const { rows: groupRows } = await client.query(
      `INSERT INTO menu_option_groups (
        tenant_id, menu_item_id, name, description, required, min_select, max_select, sort_order, active
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      RETURNING *`,
      [
        tenantId,
        menuItemId,
        group.name,
        group.description,
        group.required,
        group.minSelect,
        group.maxSelect,
        group.sortOrder,
        group.active,
      ]
    );
    const createdGroup = groupRows[0];
    const createdItems = [];

    for (const item of group.items) {
      const { rows: itemRows } = await client.query(
        `INSERT INTO menu_option_items (
          tenant_id, option_group_id, name, price_delta, available, sort_order
        ) VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING *`,
        [tenantId, createdGroup.id, item.name, item.priceDelta, item.available, item.sortOrder]
      );
      createdItems.push(itemRows[0]);
    }

    createdGroups.push({ ...createdGroup, items: createdItems });
  }

  return createdGroups;
}

export function enrichMenuItemsWithCosts(items, ingredients = [], optionGroupsMap = new Map()) {
  const ingMap = new Map();
  for (const ing of ingredients) {
    if (!ingMap.has(ing.menu_item_id)) ingMap.set(ing.menu_item_id, []);
    const lineCost = mulMoneyByQty(ing.stock_unit_cost, ing.quantity_required);
    ingMap.get(ing.menu_item_id).push({
      ...ing,
      line_cost: lineCost,
    });
  }

  return items.map((item) => {
    const recipe = ingMap.get(item.id) || [];
    const calculatedCost = sumRecipeCost(recipe);
    const salePrice = roundMoney(item.sale_price);
    const currentMarginPct =
      salePrice > 0 ? calculateMarginPctDecimal(salePrice, calculatedCost) : 0;
    const suggestedPrice =
      calculatedCost > 0
        ? calculateSuggestedPriceDecimal(calculatedCost, Number(item.target_margin_pct))
        : salePrice;

    return {
      ...item,
      sale_price: salePrice,
      ingredients: recipe,
      optionGroups: optionGroupsMap.get(item.id) || [],
      calculatedCost,
      currentMarginPct,
      suggestedPrice,
    };
  });
}
