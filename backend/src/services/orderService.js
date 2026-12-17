import crypto from 'node:crypto';
import { withTransaction } from '../db/pool.js';
import {
  ALLOWED_FULFILLMENT_TYPES,
  ALLOWED_PAYMENT_METHODS,
} from '../middleware/validationMiddleware.js';
import {
  addMoney,
  addQuantity,
  mulMoneyByQty,
  mulQuantity,
  roundMoney,
  roundQuantity,
  subMoney,
} from '../utils/decimal.js';
import { getOptionGroupsByMenuItemIds } from './catalogService.js';
import { roundCurrency, validateAndCalculateCoupon } from './couponService.js';
import {
  enqueueAvailabilitySyncForMenuItems,
  recalculateStockImpact,
} from './channels/sharedInventoryService.js';
import { buildPixChargeSummary, getStorePixSettings, renderPixQrCode } from './pixService.js';

export { ALLOWED_FULFILLMENT_TYPES, ALLOWED_PAYMENT_METHODS };

export const ORDER_STATUSES = [
  'PENDENTE',
  'CONFIRMADO',
  'EM_PREPARO',
  'SAIU_ENTREGA',
  'ENTREGUE',
  'CANCELADO',
];

export const PAYMENT_STATUSES = Object.freeze([
  'AGUARDANDO_PAGAMENTO',
  'APROVADO',
  'RECUSADO',
  'EXPIRADO',
  'ESTORNADO_PARCIAL',
  'ESTORNADO',
  'CANCELADO',
]);

export const ORDER_STATUS_TRANSITIONS = Object.freeze({
  PENDENTE: Object.freeze(['CONFIRMADO', 'CANCELADO']),
  CONFIRMADO: Object.freeze(['EM_PREPARO', 'CANCELADO']),
  EM_PREPARO: Object.freeze(['SAIU_ENTREGA', 'ENTREGUE', 'CANCELADO']),
  SAIU_ENTREGA: Object.freeze(['ENTREGUE', 'CANCELADO']),
  ENTREGUE: Object.freeze([]),
  CANCELADO: Object.freeze([]),
});

export function normalizeFulfillmentType(raw = 'DELIVERY') {
  const normalized = String(raw || 'DELIVERY').trim().toUpperCase();
  if (!ALLOWED_FULFILLMENT_TYPES.includes(normalized)) {
    const err = new Error(
      `Tipo de atendimento inválido. Use: ${ALLOWED_FULFILLMENT_TYPES.join(', ')}.`
    );
    err.status = 400;
    err.code = 'VALIDATION_ERROR';
    throw err;
  }
  return normalized;
}

export function getAllowedNextStatuses(currentStatus, fulfillmentType = 'DELIVERY') {
  const status = String(currentStatus || '').trim().toUpperCase();
  const ft = String(fulfillmentType || 'DELIVERY').trim().toUpperCase();
  if (status === 'EM_PREPARO') {
    return ft === 'PICKUP' ? ['ENTREGUE', 'CANCELADO'] : ['SAIU_ENTREGA', 'CANCELADO'];
  }
  return [...(ORDER_STATUS_TRANSITIONS[status] || [])];
}

export function canTransitionOrderStatus(fromStatus, toStatus, fulfillmentType = 'DELIVERY') {
  return getAllowedNextStatuses(fromStatus, fulfillmentType).includes(toStatus);
}

export function normalizeIdempotencyKey(raw) {
  if (raw === undefined || raw === null) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  if (!/^[A-Za-z0-9._:-]{1,120}$/.test(trimmed)) {
    const err = new Error(
      'Idempotency-Key inválida (use 1 a 120 caracteres: letras, números, ., _, :, -).'
    );
    err.status = 400;
    err.code = 'VALIDATION_ERROR';
    throw err;
  }
  return trimmed;
}

export function computeOrderRequestFingerprint(payload = {}, tenantId = 1) {
  const fulfillmentType = normalizeFulfillmentType(payload.fulfillmentType || 'DELIVERY');
  const items = Array.isArray(payload.items) ? payload.items : [];
  const normalizedItems = items
    .map((item) => {
      const optionIds = Array.isArray(item?.selectedOptionIds)
        ? [...new Set(item.selectedOptionIds.map((id) => Number(id)).filter((n) => Number.isInteger(n) && n > 0))].sort(
            (a, b) => a - b
          )
        : [];
      return {
        menuItemId: Number(item?.menuItemId) || 0,
        quantity: Number(item?.quantity) || 0,
        selectedOptionIds: optionIds,
        notes: typeof item?.notes === 'string' ? item.notes.trim() : '',
      };
    })
    .sort((a, b) => {
      if (a.menuItemId !== b.menuItemId) return a.menuItemId - b.menuItemId;
      const optCmp = a.selectedOptionIds.join(',').localeCompare(b.selectedOptionIds.join(','));
      if (optCmp !== 0) return optCmp;
      return a.notes.localeCompare(b.notes);
    });

  const canonical = {
    tenantId: Number(tenantId) || 1,
    customerName: String(payload.customerName || '').trim().toLowerCase(),
    customerPhone: String(payload.customerPhone || '').replace(/\D/g, ''),
    fulfillmentType,
    serviceAreaId:
      fulfillmentType === 'DELIVERY' && payload.serviceAreaId ? Number(payload.serviceAreaId) : null,
    addressStreet:
      fulfillmentType === 'DELIVERY' ? String(payload.addressStreet || '').trim().toLowerCase() : '',
    addressNumber:
      fulfillmentType === 'DELIVERY' ? String(payload.addressNumber || '').trim().toLowerCase() : '',
    addressComplement:
      fulfillmentType === 'DELIVERY' ? String(payload.addressComplement || '').trim().toLowerCase() : '',
    paymentMethod: String(payload.paymentMethod || 'PIX').trim().toUpperCase(),
    couponCode: String(payload.couponCode || '').trim().toUpperCase(),
    notes: String(payload.notes || '').trim(),
    items: normalizedItems,
  };

  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function generateOrderCode() {
  return `DOC-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

function normalizeSelectedOptionIds(rawIds) {
  if (rawIds === undefined || rawIds === null) return [];
  if (!Array.isArray(rawIds)) {
    const err = new Error('selectedOptionIds deve ser uma lista.');
    err.status = 400;
    err.code = 'VALIDATION_ERROR';
    throw err;
  }
  const seen = new Set();
  const normalized = [];
  for (const raw of rawIds) {
    const num = Number(raw);
    if (!Number.isInteger(num) || num <= 0) {
      const err = new Error('ID de adicional selecionado inválido.');
      err.status = 400;
      err.code = 'VALIDATION_ERROR';
      throw err;
    }
    if (seen.has(num)) {
      const err = new Error('Não repita o mesmo adicional no mesmo item.');
      err.status = 400;
      err.code = 'VALIDATION_ERROR';
      throw err;
    }
    seen.add(num);
    normalized.push(num);
  }
  return normalized;
}

/**
 * Calculate full order breakdown (items + option groups subtotal, shipping or pickup, coupon discount, total).
 */
export async function quoteOrder(
  db,
  { items, serviceAreaId, fulfillmentType = 'DELIVERY', couponCode, tenantId = 1 }
) {
  if (!Array.isArray(items) || items.length === 0) {
    const err = new Error('O carrinho está vazio.');
    err.status = 400;
    err.code = 'VALIDATION_ERROR';
    throw err;
  }

  const normalizedFulfillment = normalizeFulfillmentType(fulfillmentType);

  const menuIds = [...new Set(items.map((i) => Number(i.menuItemId)).filter(Boolean))];
  if (menuIds.length === 0) {
    const err = new Error('Itens inválidos no carrinho.');
    err.status = 400;
    err.code = 'VALIDATION_ERROR';
    throw err;
  }

  const { rows: menuRows } = await db.query(
    `SELECT * FROM menu_items WHERE id = ANY($1::int[]) AND tenant_id = $2`,
    [menuIds, tenantId]
  );
  const menuMap = new Map(menuRows.map((m) => [m.id, m]));

  const optionGroupsMap = await getOptionGroupsByMenuItemIds(db, menuIds, tenantId, {
    onlyActive: true,
  });

  let subtotal = 0;
  const resolvedItems = [];

  for (const item of items) {
    const menuId = Number(item.menuItemId);
    const quantity = Number(item.quantity);
    if (!Number.isInteger(quantity) || quantity <= 0) {
      const err = new Error('Quantidade inválida para item do pedido.');
      err.status = 400;
      err.code = 'VALIDATION_ERROR';
      throw err;
    }

    const menuItem = menuMap.get(menuId);
    if (!menuItem) {
      const err = new Error(`Produto #${menuId} não encontrado no cardápio.`);
      err.status = 404;
      err.code = 'NOT_FOUND';
      throw err;
    }
    if (!menuItem.available) {
      const err = new Error(`O produto "${menuItem.name}" está indisponível no momento.`);
      err.status = 400;
      err.code = 'ITEM_UNAVAILABLE';
      throw err;
    }

    const selectedOptionIds = normalizeSelectedOptionIds(item.selectedOptionIds);
    const itemOptionGroups = optionGroupsMap.get(menuId) || [];

    const optionLookup = new Map();
    for (const group of itemOptionGroups) {
      for (const opt of group.items || []) {
        if (opt.available === false) continue;
        optionLookup.set(opt.id, { group, opt });
      }
    }

    const selectedByGroup = new Map();
    const optionsSnapshot = [];
    let optionsTotal = 0;

    for (const optId of selectedOptionIds) {
      const match = optionLookup.get(optId);
      if (!match) {
        const err = new Error(
          `Adicional #${optId} inválido ou indisponível para "${menuItem.name}".`
        );
        err.status = 400;
        err.code = 'VALIDATION_ERROR';
        throw err;
      }
      const { group, opt } = match;
      selectedByGroup.set(group.id, (selectedByGroup.get(group.id) || 0) + 1);
      const priceDelta = roundMoney(opt.price_delta);
      optionsTotal = addMoney(optionsTotal, priceDelta);
      optionsSnapshot.push({
        optionGroupId: group.id,
        groupName: group.name,
        optionItemId: opt.id,
        optionName: opt.name,
        priceDelta,
      });
    }

    for (const group of itemOptionGroups) {
      const count = selectedByGroup.get(group.id) || 0;
      const effectiveMin = group.required
        ? Math.max(1, Number(group.min_select || 0))
        : Number(group.min_select || 0);
      const maxSelect = Math.max(1, Number(group.max_select || 1));

      if (count < effectiveMin) {
        const err = new Error(
          `Selecione pelo menos ${effectiveMin} opção(ões) em "${group.name}" para "${menuItem.name}".`
        );
        err.status = 400;
        err.code = 'VALIDATION_ERROR';
        throw err;
      }
      if (count > maxSelect) {
        const err = new Error(
          `Selecione no máximo ${maxSelect} opção(ões) em "${group.name}" para "${menuItem.name}".`
        );
        err.status = 400;
        err.code = 'VALIDATION_ERROR';
        throw err;
      }
    }

    const baseUnitPrice = roundMoney(menuItem.sale_price);
    const unitPrice = addMoney(baseUnitPrice, optionsTotal);
    const lineTotal = mulMoneyByQty(unitPrice, quantity);
    subtotal = addMoney(subtotal, lineTotal);

    const itemNotes =
      typeof item.notes === 'string' && item.notes.trim() ? item.notes.trim().slice(0, 250) : null;

    resolvedItems.push({
      menuItem,
      quantity,
      baseUnitPrice,
      optionsTotal,
      unitPrice,
      lineTotal,
      optionsSnapshot,
      notes: itemNotes,
    });
  }

  let serviceArea = null;
  let deliveryFee = 0;
  let freeShippingApplied = false;

  if (normalizedFulfillment === 'DELIVERY' && serviceAreaId) {
    const { rows: areaRows } = await db.query(
      `SELECT * FROM service_areas WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
      [Number(serviceAreaId), tenantId]
    );
    if (areaRows.length === 0) {
      const err = new Error('Área de atendimento (bairro) não encontrada.');
      err.status = 404;
      err.code = 'NOT_FOUND';
      throw err;
    }
    serviceArea = areaRows[0];
    if (!serviceArea.active) {
      const err = new Error(`No momento não atendemos o bairro ${serviceArea.neighborhood}.`);
      err.status = 400;
      err.code = 'VALIDATION_ERROR';
      throw err;
    }

    const freeMin =
      serviceArea.free_shipping_min_order !== null
        ? Number(serviceArea.free_shipping_min_order)
        : null;
    if (freeMin !== null && subtotal >= freeMin) {
      deliveryFee = 0;
      freeShippingApplied = true;
    } else {
      deliveryFee = roundMoney(serviceArea.delivery_fee);
    }
  }

  let discountAmount = 0;
  let coupon = null;
  let couponError = null;

  if (couponCode && couponCode.trim() !== '') {
    const couponCheck = await validateAndCalculateCoupon(db, couponCode, subtotal, tenantId);
    if (!couponCheck.valid) {
      couponError = couponCheck.error;
    } else {
      coupon = couponCheck.coupon;
      discountAmount = couponCheck.discountAmount;
    }
  }

  const total = roundMoney(Math.max(0, subMoney(addMoney(subtotal, deliveryFee), discountAmount)));

  return {
    fulfillmentType: normalizedFulfillment,
    items: resolvedItems,
    serviceArea,
    subtotal,
    deliveryFee,
    freeShippingApplied,
    coupon,
    couponError,
    discountAmount,
    total,
  };
}

/**
 * Deduct or return stock items based on ordered menu items' recipes without N+1 ingredient queries.
 */
export async function adjustStockForOrder(
  client,
  orderId,
  orderItems,
  direction = 'DEDUCT',
  tenantId = 1,
  options = {}
) {
  const { allowNegativeOverride = false } = options;
  const factor = direction === 'DEDUCT' ? -1 : 1;
  const movementType = direction === 'DEDUCT' ? 'ORDER_DEDUCTION' : 'ORDER_RETURN';
  const menuItemsQty = new Map();

  for (const item of orderItems) {
    if (!item.menu_item_id) continue;
    const prev = menuItemsQty.get(item.menu_item_id) || 0;
    menuItemsQty.set(item.menu_item_id, prev + Number(item.quantity));
  }

  const menuIds = [...menuItemsQty.keys()].sort((a, b) => a - b);
  if (menuIds.length === 0) {
    return { touchedStockIds: [] };
  }

  await client.query(
    `SELECT id FROM menu_items WHERE id = ANY($1::int[]) AND tenant_id = $2 ORDER BY id FOR UPDATE`,
    [menuIds, tenantId]
  );

  for (const menuId of menuIds) {
    const preparedDelta = menuItemsQty.get(menuId) * factor;
    await client.query(
      `UPDATE menu_items
       SET prepared_quantity = GREATEST(0, prepared_quantity + $1), updated_at = NOW()
       WHERE id = $2 AND tenant_id = $3`,
      [preparedDelta, menuId, tenantId]
    );
  }

  const { rows: allIngredients } = await client.query(
    `SELECT mii.menu_item_id, mii.stock_item_id, mii.quantity_required, si.unit_cost
     FROM menu_item_ingredients mii
     JOIN stock_items si ON si.id = mii.stock_item_id
     WHERE mii.menu_item_id = ANY($1::int[]) AND si.tenant_id = $2
     ORDER BY mii.stock_item_id`,
    [menuIds, tenantId]
  );

  const stockAggregates = new Map();
  for (const ing of allIngredients) {
    const orderedQty = menuItemsQty.get(ing.menu_item_id) || 0;
    if (!orderedQty) continue;
    const delta = mulQuantity(ing.quantity_required, orderedQty * factor, 3);
    const current = stockAggregates.get(ing.stock_item_id) || { delta: 0, unitCost: ing.unit_cost };
    current.delta = addQuantity(current.delta, delta, 3);
    stockAggregates.set(ing.stock_item_id, current);
  }

  const touchedStockIds = [...stockAggregates.keys()].sort((a, b) => a - b);
  const origin = direction === 'DEDUCT' ? 'ORDER' : 'ORDER_CANCEL';
  const reason =
    direction === 'DEDUCT'
      ? `Baixa automática do pedido #${orderId}`
      : `Estorno do pedido cancelado #${orderId}`;

  const lockedMap = new Map();
  if (touchedStockIds.length > 0) {
    const { rows: lockedStock } = await client.query(
      `SELECT id, name, unit, quantity, unit_cost, allow_negative_stock, active
       FROM stock_items
       WHERE id = ANY($1::int[]) AND tenant_id = $2
       ORDER BY id
       FOR UPDATE`,
      [touchedStockIds, tenantId]
    );
    for (const row of lockedStock) {
      lockedMap.set(row.id, row);
    }
  }

  for (const stockId of touchedStockIds) {
    const { delta, unitCost } = stockAggregates.get(stockId);
    const cleanDelta = roundQuantity(delta, 3);
    const locked = lockedMap.get(stockId);
    const balanceBefore = locked ? roundQuantity(locked.quantity, 3) : null;
    const balanceAfter =
      balanceBefore !== null ? roundQuantity(addQuantity(balanceBefore, cleanDelta, 3), 3) : null;

    if (
      direction === 'DEDUCT' &&
      locked &&
      !allowNegativeOverride &&
      balanceAfter < 0 &&
      !locked.allow_negative_stock
    ) {
      const err = new Error(
        `Estoque insuficiente para "${locked.name || 'insumo'}" ao finalizar o pedido.`
      );
      err.status = 409;
      err.code = 'INSUFFICIENT_STOCK';
      throw err;
    }

    await client.query(
      `UPDATE stock_items
       SET quantity = quantity + $1, updated_at = NOW()
       WHERE id = $2 AND tenant_id = $3`,
      [cleanDelta, stockId, tenantId]
    );
    await client.query(
      `INSERT INTO stock_movements (
        stock_item_id, movement_type, quantity_delta, unit_cost_snapshot,
        reason, order_id, origin, actor_name, balance_before, balance_after, tenant_id
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        stockId,
        movementType,
        cleanDelta,
        unitCost,
        reason,
        orderId,
        origin,
        'Sistema (Pedido)',
        balanceBefore,
        balanceAfter,
        tenantId,
      ]
    );
  }

  return { touchedStockIds };
}

async function fetchHydratedOrder(client, order, tenantId) {
  const { rows: orderItems } = await client.query(
    `SELECT * FROM order_items WHERE order_id = $1 ORDER BY id`,
    [order.id]
  );
  const { rows: statusHistory } = await client.query(
    `SELECT * FROM order_status_history
     WHERE order_id = $1 AND tenant_id = $2
     ORDER BY created_at ASC, id ASC`,
    [order.id, tenantId]
  );
  let estimatedMinutes = null;
  if (order.service_area_id) {
    const { rows: areaRows } = await client.query(
      `SELECT estimated_minutes FROM service_areas WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
      [order.service_area_id, tenantId]
    );
    estimatedMinutes = areaRows[0]?.estimated_minutes ?? null;
  }

  let pixSummary = null;
  if (order.payment_method === 'PIX' && order.pix_payload) {
    const settings = await getStorePixSettings(client, tenantId);
    pixSummary = {
      payload: order.pix_payload,
      txid: order.pix_txid,
      pixKey: settings?.pix_key,
      keyType: settings?.pix_key_type,
      merchantName: settings?.pix_merchant_name || settings?.store_name,
      merchantCity: settings?.pix_merchant_city,
      amount: roundCurrency(order.total),
    };
  }

  return {
    txOrder: order,
    insertedItems: orderItems,
    statusHistory,
    estimatedMinutes,
    pixSummary,
  };
}

/**
 * Create a new customer order inside a PostgreSQL transaction with idempotency, snapshot and concurrency protection.
 */
export async function createOrder(db, payload, tenantId = 1, options = {}) {
  const {
    customerName,
    customerPhone,
    customerEmail,
    fulfillmentType = 'DELIVERY',
    serviceAreaId,
    addressStreet,
    addressNumber,
    addressComplement,
    addressZip,
    paymentMethod = 'PIX',
    notes,
    couponCode,
    items,
  } = payload;

  const cleanCustomerEmail =
    customerEmail && String(customerEmail).trim()
      ? String(customerEmail).trim().toLowerCase().slice(0, 160)
      : null;
  const cleanAddressZip =
    addressZip && String(addressZip).trim()
      ? String(addressZip).replace(/\D/g, '').slice(0, 8) || null
      : null;

  const idempotencyKey = normalizeIdempotencyKey(options.idempotencyKey ?? payload.idempotencyKey);
  const normalizedFulfillment = normalizeFulfillmentType(fulfillmentType);

  if (!customerName?.trim() || !customerPhone?.trim()) {
    const err = new Error('Nome e telefone do cliente são obrigatórios.');
    err.status = 400;
    err.code = 'VALIDATION_ERROR';
    throw err;
  }
  if (normalizedFulfillment === 'DELIVERY') {
    if (!serviceAreaId) {
      const err = new Error('Selecione o bairro de entrega.');
      err.status = 400;
      err.code = 'VALIDATION_ERROR';
      throw err;
    }
    if (!addressStreet?.trim() || !addressNumber?.trim()) {
      const err = new Error('Endereço (rua e número) é obrigatório.');
      err.status = 400;
      err.code = 'VALIDATION_ERROR';
      throw err;
    }
  }

  const normalizedPaymentMethod = String(paymentMethod || 'PIX').trim().toUpperCase();
  if (!ALLOWED_PAYMENT_METHODS.includes(normalizedPaymentMethod)) {
    const err = new Error(`Forma de pagamento inválida. Use: ${ALLOWED_PAYMENT_METHODS.join(', ')}.`);
    err.status = 400;
    err.code = 'VALIDATION_ERROR';
    throw err;
  }

  const requestFingerprint = computeOrderRequestFingerprint(
    {
      ...payload,
      fulfillmentType: normalizedFulfillment,
      paymentMethod: normalizedPaymentMethod,
    },
    tenantId
  );

  let result;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      result = await withTransaction(db, async (client) => {
        if (idempotencyKey) {
          await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
            `docie:idem:${tenantId}:${idempotencyKey}`,
          ]);
          const { rows: existingRows } = await client.query(
            `SELECT * FROM orders AS ord
             WHERE ord.tenant_id = $1 AND ord.idempotency_key = $2
             LIMIT 1`,
            [tenantId, idempotencyKey]
          );
          if (existingRows.length > 0) {
            const existing = existingRows[0];
            if (existing.request_fingerprint && existing.request_fingerprint !== requestFingerprint) {
              const err = new Error(
                'Esta chave de idempotência já foi utilizada para outro conteúdo de pedido.'
              );
              err.status = 409;
              err.code = 'IDEMPOTENCY_KEY_CONFLICT';
              throw err;
            }
            const hydrated = await fetchHydratedOrder(client, existing, tenantId);
            return { ...hydrated, idempotentReplay: true };
          }
        } else {
          await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
            `docie:fp:${tenantId}:${requestFingerprint}`,
          ]);
          const { rows: recentDupRows } = await client.query(
            `SELECT ord.id
             FROM orders AS ord
             WHERE ord.tenant_id = $1
               AND ord.request_fingerprint = $2
               AND ord.status <> 'CANCELADO'
               AND ord.created_at >= NOW() - INTERVAL '60 seconds'
             ORDER BY ord.created_at DESC
             LIMIT 1`,
            [tenantId, requestFingerprint]
          );
          if (recentDupRows.length > 0) {
            const err = new Error(
              'Pedido idêntico acabou de ser recebido. Aguarde alguns instantes antes de reenviar.'
            );
            err.status = 409;
            err.code = 'DUPLICATE_ORDER';
            throw err;
          }
        }

        const requestedMenuIds = [
          ...new Set((items || []).map((i) => Number(i.menuItemId)).filter(Boolean)),
        ].sort((a, b) => a - b);
        if (requestedMenuIds.length > 0) {
          await client.query(
            `SELECT id FROM menu_items WHERE id = ANY($1::int[]) AND tenant_id = $2 ORDER BY id FOR UPDATE`,
            [requestedMenuIds, tenantId]
          );
          await client.query(
            `SELECT si.id
             FROM stock_items si
             JOIN menu_item_ingredients mii ON mii.stock_item_id = si.id
             WHERE mii.menu_item_id = ANY($1::int[]) AND si.tenant_id = $2
             ORDER BY si.id
             FOR UPDATE OF si`,
            [requestedMenuIds, tenantId]
          );
        }

        const quote = await quoteOrder(client, {
          items,
          serviceAreaId: normalizedFulfillment === 'DELIVERY' ? serviceAreaId : null,
          fulfillmentType: normalizedFulfillment,
          couponCode,
          tenantId,
        });

        if (couponCode && couponCode.trim() && quote.couponError) {
          const err = new Error(quote.couponError);
          err.status = 400;
          err.code = 'INVALID_COUPON';
          throw err;
        }

        const orderCode = generateOrderCode();

        let pixSummary = null;
        if (normalizedPaymentMethod === 'PIX') {
          const settings = await getStorePixSettings(client, tenantId);
          if (settings?.pix_enabled && settings?.pix_key) {
            pixSummary = buildPixChargeSummary({
              pixKey: settings.pix_key,
              keyType: settings.pix_key_type,
              merchantName: settings.pix_merchant_name || settings.store_name,
              merchantCity: settings.pix_merchant_city,
              amount: quote.total,
              txid: orderCode,
              description: `Pedido ${orderCode}`,
            });
          }
        }

        const persistedAreaId =
          normalizedFulfillment === 'DELIVERY' ? quote.serviceArea.id : null;
        const neighborhoodSnapshot =
          normalizedFulfillment === 'DELIVERY'
            ? quote.serviceArea.neighborhood
            : 'Retirada no balcão';
        const persistedStreet =
          normalizedFulfillment === 'DELIVERY'
            ? addressStreet.trim()
            : 'Retirada no estabelecimento';
        const persistedNumber =
          normalizedFulfillment === 'DELIVERY' ? addressNumber.trim() : 'S/N';
        const persistedComplement =
          normalizedFulfillment === 'DELIVERY' ? addressComplement?.trim() || null : null;

        // Preserve $1..$23 positional order for backwards compatibility with existing unit mocks
        const { rows: orderRows } = await client.query(
          `INSERT INTO orders (
            order_code, customer_name, customer_phone, service_area_id,
            neighborhood_snapshot, address_street, address_number, address_complement,
            payment_method, pix_payload, pix_txid, notes, coupon_id, coupon_code_snapshot,
            subtotal, delivery_fee, discount_amount, total, status, stock_deducted, tenant_id,
            fulfillment_type, payment_status, idempotency_key, request_fingerprint,
            customer_email, address_zip
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,'PENDENTE',TRUE,$19,$20,$21,$22,$23,$24,$25)
          RETURNING *`,
          [
            orderCode,
            customerName.trim(),
            customerPhone.trim(),
            persistedAreaId,
            neighborhoodSnapshot,
            persistedStreet,
            persistedNumber,
            persistedComplement,
            normalizedPaymentMethod,
            pixSummary?.payload || null,
            pixSummary?.txid || null,
            notes?.trim() || null,
            quote.coupon ? quote.coupon.id : null,
            quote.coupon ? quote.coupon.code : null,
            quote.subtotal,
            quote.deliveryFee,
            quote.discountAmount,
            quote.total,
            tenantId,
            normalizedFulfillment,
            'AGUARDANDO_PAGAMENTO',
            idempotencyKey,
            requestFingerprint,
            cleanCustomerEmail,
            normalizedFulfillment === 'DELIVERY' ? cleanAddressZip : null,
          ]
        );

        const order = orderRows[0];
        const insertedItems = [];

        // Preserve $1..$6 positional order for backwards compatibility with existing unit mocks
        for (const line of quote.items) {
          const { rows: itemRows } = await client.query(
            `INSERT INTO order_items (
              order_id, menu_item_id, item_name_snapshot, unit_price_snapshot, quantity, line_total,
              item_description_snapshot, base_unit_price_snapshot, options_snapshot_json, options_total_snapshot, notes
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11)
            RETURNING *`,
            [
              order.id,
              line.menuItem.id,
              line.menuItem.name,
              line.unitPrice,
              line.quantity,
              line.lineTotal,
              line.menuItem.description || null,
              line.baseUnitPrice,
              JSON.stringify(line.optionsSnapshot || []),
              line.optionsTotal || 0,
              line.notes || null,
            ]
          );
          insertedItems.push(itemRows[0]);
        }

        if (quote.coupon) {
          const { rows: couponUpdateRows } = await client.query(
            `UPDATE coupons
             SET used_count = used_count + 1
             WHERE id = $1
               AND tenant_id = $2
               AND active = TRUE
               AND (max_uses IS NULL OR used_count < max_uses)
             RETURNING id`,
            [quote.coupon.id, tenantId]
          );
          if (couponUpdateRows.length === 0) {
            const err = new Error('Este cupom atingiu o limite máximo de usos ou está inativo.');
            err.status = 409;
            err.code = 'COUPON_EXHAUSTED';
            throw err;
          }
        }

        const { touchedStockIds } = await adjustStockForOrder(
          client,
          order.id,
          insertedItems,
          'DEDUCT',
          tenantId
        );

        const { rows: historyRows } = await client.query(
          `INSERT INTO order_status_history (
            tenant_id, order_id, from_status, to_status, reason, actor_user_id, actor_name, source
          ) VALUES ($1, $2, NULL, 'PENDENTE', $3, NULL, $4, 'STOREFRONT')
          RETURNING *`,
          [tenantId, order.id, 'Pedido criado pelo cliente', customerName.trim()]
        );

        await enqueueAvailabilitySyncForMenuItems(
          client,
          insertedItems.map((i) => i.menu_item_id),
          tenantId
        );
        await recalculateStockImpact(client, touchedStockIds, tenantId);

        return {
          txOrder: order,
          insertedItems,
          statusHistory: historyRows,
          estimatedMinutes: quote.serviceArea ? quote.serviceArea.estimated_minutes : null,
          pixSummary,
          idempotentReplay: false,
        };
      });
      break;
    } catch (err) {
      if (err?.code === '23505' && idempotencyKey && String(err?.constraint || '').includes('idempotency')) {
        result = await withTransaction(db, async (client) => {
          const { rows: existingRows } = await client.query(
            `SELECT * FROM orders AS ord
             WHERE ord.tenant_id = $1 AND ord.idempotency_key = $2
             LIMIT 1`,
            [tenantId, idempotencyKey]
          );
          if (existingRows.length === 0) throw err;
          const existing = existingRows[0];
          if (existing.request_fingerprint && existing.request_fingerprint !== requestFingerprint) {
            const conflictErr = new Error(
              'Esta chave de idempotência já foi utilizada para outro conteúdo de pedido.'
            );
            conflictErr.status = 409;
            conflictErr.code = 'IDEMPOTENCY_KEY_CONFLICT';
            throw conflictErr;
          }
          const hydrated = await fetchHydratedOrder(client, existing, tenantId);
          return { ...hydrated, idempotentReplay: true };
        });
        break;
      }
      if (err?.code === '23505' && String(err?.constraint || '').includes('order_code') && attempt < 3) {
        continue;
      }
      throw err;
    }
  }

  const { txOrder, insertedItems, statusHistory, estimatedMinutes, pixSummary, idempotentReplay } = result;

  let pix = null;
  if (pixSummary) {
    const qrCodeDataUrl = await renderPixQrCode(pixSummary.payload);
    pix = { ...pixSummary, qrCodeDataUrl };
  }

  return {
    ...txOrder,
    fulfillment_type: txOrder.fulfillment_type || normalizedFulfillment,
    payment_status: txOrder.payment_status || 'AGUARDANDO_PAGAMENTO',
    items: insertedItems,
    statusHistory: statusHistory || [],
    allowedNextStatuses: getAllowedNextStatuses(
      txOrder.status || 'PENDENTE',
      txOrder.fulfillment_type || normalizedFulfillment
    ),
    estimatedMinutes,
    pix,
    idempotentReplay: Boolean(idempotentReplay),
  };
}

/**
 * Update order status enforcing explicit state machine, status history audit log, and compensatory stock/coupon return on cancel.
 */
export async function updateOrderStatus(db, orderId, newStatus, tenantId = 1, options = {}) {
  const normalizedTarget = String(newStatus || '').trim().toUpperCase();
  if (!ORDER_STATUSES.includes(normalizedTarget)) {
    const err = new Error('Status de pedido inválido.');
    err.status = 400;
    err.code = 'VALIDATION_ERROR';
    throw err;
  }

  const cleanReason =
    typeof options.reason === 'string' && options.reason.trim()
      ? options.reason.trim().slice(0, 400)
      : null;

  return withTransaction(db, async (client) => {
    const { rows } = await client.query(
      `SELECT * FROM orders WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
      [orderId, tenantId]
    );
    if (rows.length === 0) {
      const err = new Error('Pedido não encontrado.');
      err.status = 404;
      err.code = 'ORDER_NOT_FOUND';
      throw err;
    }
    const order = rows[0];
    const fulfillmentType = order.fulfillment_type || 'DELIVERY';

    if (options.allowIdempotentCancel && normalizedTarget === 'CANCELADO' && order.status === 'CANCELADO') {
      const hydrated = await fetchHydratedOrder(client, order, tenantId);
      return {
        ...hydrated.txOrder,
        items: hydrated.insertedItems,
        statusHistory: hydrated.statusHistory,
        allowedNextStatuses: getAllowedNextStatuses(order.status, fulfillmentType),
        alreadyCancelled: true,
      };
    }

    if (!canTransitionOrderStatus(order.status, normalizedTarget, fulfillmentType)) {
      const allowed = getAllowedNextStatuses(order.status, fulfillmentType);
      const err = new Error(
        `Transição de status inválida (${order.status} → ${normalizedTarget}). Permitidos: ${
          allowed.length > 0 ? allowed.join(', ') : 'nenhum (estado final)'
        }.`
      );
      err.status = 409;
      err.code = 'INVALID_STATUS_TRANSITION';
      err.allowedNextStatuses = allowed;
      throw err;
    }

    const { rows: orderItems } = await client.query(
      `SELECT * FROM order_items WHERE order_id = $1 ORDER BY id`,
      [order.id]
    );

    let stockDeducted = order.stock_deducted;
    let touchedStockIds = [];

    if (normalizedTarget === 'CANCELADO') {
      if (order.stock_deducted) {
        ({ touchedStockIds } = await adjustStockForOrder(client, order.id, orderItems, 'RETURN', tenantId));
        stockDeducted = false;
      }
      if (order.coupon_id) {
        await client.query(
          `UPDATE coupons
           SET used_count = GREATEST(0, used_count - 1)
           WHERE id = $1 AND tenant_id = $2`,
          [order.coupon_id, tenantId]
        );
      }
    }

    // Preserve $1..$4 positions for backwards compatibility with existing unit mocks
    const { rows: updated } = await client.query(
      `UPDATE orders
       SET status = $1::varchar,
           stock_deducted = $2,
           updated_at = NOW(),
           payment_status = CASE WHEN $1::varchar = 'CANCELADO' AND payment_status NOT IN ('APROVADO', 'ESTORNADO_PARCIAL', 'ESTORNADO') THEN 'CANCELADO' ELSE payment_status END,
           cancellation_reason = CASE WHEN $1::varchar = 'CANCELADO' THEN COALESCE($5::text, cancellation_reason) ELSE cancellation_reason END,
           cancelled_at = CASE WHEN $1::varchar = 'CANCELADO' THEN NOW() ELSE cancelled_at END
       WHERE id = $3 AND tenant_id = $4
       RETURNING *`,
      [normalizedTarget, stockDeducted, order.id, tenantId, cleanReason]
    );

    if (normalizedTarget === 'CANCELADO') {
      await client.query(
        `UPDATE payments
         SET status = 'CANCELADO',
             provider_status = COALESCE(provider_status, 'order_cancelled'),
             updated_at = NOW()
         WHERE order_id = $1
           AND tenant_id = $2
           AND status = 'AGUARDANDO_PAGAMENTO'
           AND provider_payment_id IS NULL`,
        [order.id, tenantId]
      );
    }

    await client.query(
      `INSERT INTO order_status_history (
        tenant_id, order_id, from_status, to_status, reason, actor_user_id, actor_name, source
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        tenantId,
        order.id,
        order.status,
        normalizedTarget,
        cleanReason,
        options.actor?.id || null,
        options.actor?.name || 'Operador',
        options.source || 'OPERACAO',
      ]
    );

    const { rows: historyRows } = await client.query(
      `SELECT * FROM order_status_history
       WHERE order_id = $1 AND tenant_id = $2
       ORDER BY created_at ASC, id ASC`,
      [order.id, tenantId]
    );

    await enqueueAvailabilitySyncForMenuItems(
      client,
      orderItems.map((i) => i.menu_item_id),
      tenantId
    );
    await recalculateStockImpact(client, touchedStockIds, tenantId);

    const updatedOrder = updated[0];
    return {
      ...updatedOrder,
      items: orderItems,
      statusHistory: historyRows,
      allowedNextStatuses: getAllowedNextStatuses(
        updatedOrder.status,
        updatedOrder.fulfillment_type || fulfillmentType
      ),
    };
  });
}

export async function cancelOrder(db, orderId, tenantId = 1, options = {}) {
  return updateOrderStatus(db, orderId, 'CANCELADO', tenantId, {
    ...options,
    allowIdempotentCancel: true,
  });
}

export async function getOrderDetail(db, orderId, tenantId = 1) {
  const { rows: orders } = await db.query(
    `SELECT o.*, sa.estimated_minutes
     FROM orders o
     LEFT JOIN service_areas sa ON sa.id = o.service_area_id AND sa.tenant_id = o.tenant_id
     WHERE o.id = $1 AND o.tenant_id = $2
     LIMIT 1`,
    [orderId, tenantId]
  );
  if (orders.length === 0) {
    const err = new Error('Pedido não encontrado.');
    err.status = 404;
    err.code = 'ORDER_NOT_FOUND';
    throw err;
  }
  const order = orders[0];
  const { rows: items } = await db.query(
    `SELECT * FROM order_items WHERE order_id = $1 ORDER BY id`,
    [order.id]
  );
  const { rows: statusHistory } = await db.query(
    `SELECT * FROM order_status_history
     WHERE order_id = $1 AND tenant_id = $2
     ORDER BY created_at ASC, id ASC`,
    [order.id, tenantId]
  );
  return {
    ...order,
    items,
    statusHistory,
    allowedNextStatuses: getAllowedNextStatuses(order.status, order.fulfillment_type || 'DELIVERY'),
  };
}

export async function getOrderStatusHistory(db, orderId, tenantId = 1) {
  const { rows: existing } = await db.query(
    `SELECT id FROM orders AS ord WHERE ord.id = $1 AND ord.tenant_id = $2 LIMIT 1`,
    [orderId, tenantId]
  );
  if (existing.length === 0) {
    const err = new Error('Pedido não encontrado.');
    err.status = 404;
    err.code = 'ORDER_NOT_FOUND';
    throw err;
  }
  const { rows: history } = await db.query(
    `SELECT * FROM order_status_history
     WHERE order_id = $1 AND tenant_id = $2
     ORDER BY created_at ASC, id ASC`,
    [orderId, tenantId]
  );
  return history;
}
