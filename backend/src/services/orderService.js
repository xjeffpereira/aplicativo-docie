import crypto from 'node:crypto';
import { withTransaction } from '../db/pool.js';
import {
  enqueueAvailabilitySyncForMenuItems,
  recalculateStockImpact,
} from './channels/sharedInventoryService.js';
import { roundCurrency, validateAndCalculateCoupon } from './couponService.js';
import { generatePixCharge, getStorePixSettings } from './pixService.js';

export const ORDER_STATUSES = [
  'PENDENTE',
  'CONFIRMADO',
  'EM_PREPARO',
  'SAIU_ENTREGA',
  'ENTREGUE',
  'CANCELADO',
];

function generateOrderCode() {
  return `DOC-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

/**
 * Calculate full order breakdown (items subtotal, neighborhood shipping, coupon discount, total).
 */
export async function quoteOrder(db, { items, serviceAreaId, couponCode }) {
  if (!Array.isArray(items) || items.length === 0) {
    const err = new Error('O carrinho está vazio.');
    err.status = 400;
    throw err;
  }

  const menuIds = [...new Set(items.map((i) => Number(i.menuItemId)).filter(Boolean))];
  if (menuIds.length === 0) {
    const err = new Error('Itens inválidos no carrinho.');
    err.status = 400;
    throw err;
  }

  const { rows: menuRows } = await db.query(
    `SELECT * FROM menu_items WHERE id = ANY($1::int[])`,
    [menuIds]
  );
  const menuMap = new Map(menuRows.map((m) => [m.id, m]));

  let subtotal = 0;
  const resolvedItems = [];

  for (const item of items) {
    const menuId = Number(item.menuItemId);
    const quantity = Number(item.quantity);
    if (!Number.isInteger(quantity) || quantity <= 0) {
      const err = new Error('Quantidade inválida para item do pedido.');
      err.status = 400;
      throw err;
    }

    const menuItem = menuMap.get(menuId);
    if (!menuItem) {
      const err = new Error(`Produto #${menuId} não encontrado no cardápio.`);
      err.status = 404;
      throw err;
    }
    if (!menuItem.available) {
      const err = new Error(`O produto "${menuItem.name}" está indisponível no momento.`);
      err.status = 400;
      throw err;
    }

    const unitPrice = Number(menuItem.sale_price);
    const lineTotal = roundCurrency(unitPrice * quantity);
    subtotal = roundCurrency(subtotal + lineTotal);

    resolvedItems.push({
      menuItem,
      quantity,
      unitPrice,
      lineTotal,
    });
  }

  let serviceArea = null;
  let deliveryFee = 0;
  let freeShippingApplied = false;

  if (serviceAreaId) {
    const { rows: areaRows } = await db.query(
      `SELECT * FROM service_areas WHERE id = $1 LIMIT 1`,
      [Number(serviceAreaId)]
    );
    if (areaRows.length === 0) {
      const err = new Error('Área de atendimento (bairro) não encontrada.');
      err.status = 404;
      throw err;
    }
    serviceArea = areaRows[0];
    if (!serviceArea.active) {
      const err = new Error(`No momento não atendemos o bairro ${serviceArea.neighborhood}.`);
      err.status = 400;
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
      deliveryFee = roundCurrency(Number(serviceArea.delivery_fee));
    }
  }

  let discountAmount = 0;
  let coupon = null;
  let couponError = null;

  if (couponCode && couponCode.trim() !== '') {
    const couponCheck = await validateAndCalculateCoupon(db, couponCode, subtotal);
    if (!couponCheck.valid) {
      couponError = couponCheck.error;
    } else {
      coupon = couponCheck.coupon;
      discountAmount = couponCheck.discountAmount;
    }
  }

  const total = roundCurrency(Math.max(0, subtotal + deliveryFee - discountAmount));

  return {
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
 * Deduct or return stock items based on ordered menu items' recipes.
 */
export async function adjustStockForOrder(client, orderId, orderItems, direction = 'DEDUCT') {
  const factor = direction === 'DEDUCT' ? -1 : 1;
  const movementType = direction === 'DEDUCT' ? 'ORDER_DEDUCTION' : 'ORDER_RETURN';
  const touchedStockIds = new Set();

  for (const item of orderItems) {
    if (!item.menu_item_id) continue;

    // Update prepared ready-to-sell quantity on the menu item
    const preparedDelta = Number(item.quantity) * factor;
    await client.query(
      `UPDATE menu_items
       SET prepared_quantity = GREATEST(0, prepared_quantity + $1), updated_at = NOW()
       WHERE id = $2`,
      [preparedDelta, item.menu_item_id]
    );

    const { rows: ingredients } = await client.query(
      `SELECT mii.stock_item_id, mii.quantity_required, si.unit_cost
       FROM menu_item_ingredients mii
       JOIN stock_items si ON si.id = mii.stock_item_id
       WHERE mii.menu_item_id = $1`,
      [item.menu_item_id]
    );

    for (const ing of ingredients) {
      touchedStockIds.add(ing.stock_item_id);
      const delta = Number(ing.quantity_required) * Number(item.quantity) * factor;
      await client.query(
        `UPDATE stock_items
         SET quantity = quantity + $1, updated_at = NOW()
         WHERE id = $2`,
        [delta, ing.stock_item_id]
      );
      await client.query(
        `INSERT INTO stock_movements (stock_item_id, movement_type, quantity_delta, unit_cost_snapshot, reason, order_id)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          ing.stock_item_id,
          movementType,
          delta,
          ing.unit_cost,
          direction === 'DEDUCT' ? `Baixa automática do pedido #${orderId}` : `Estorno do pedido cancelado #${orderId}`,
          orderId,
        ]
      );
    }
  }

  return { touchedStockIds: [...touchedStockIds] };
}

/**
 * Create a new customer order inside a PostgreSQL transaction.
 */
export async function createOrder(db, payload) {
  const {
    customerName,
    customerPhone,
    serviceAreaId,
    addressStreet,
    addressNumber,
    addressComplement,
    paymentMethod = 'PIX',
    notes,
    couponCode,
    items,
  } = payload;

  if (!customerName?.trim() || !customerPhone?.trim()) {
    const err = new Error('Nome e telefone do cliente são obrigatórios.');
    err.status = 400;
    throw err;
  }
  if (!serviceAreaId) {
    const err = new Error('Selecione o bairro de entrega.');
    err.status = 400;
    throw err;
  }
  if (!addressStreet?.trim() || !addressNumber?.trim()) {
    const err = new Error('Endereço (rua e número) é obrigatório.');
    err.status = 400;
    throw err;
  }

  return withTransaction(db, async (client) => {
    const requestedMenuIds = [...new Set(items.map((i) => Number(i.menuItemId)).filter(Boolean))];
    if (requestedMenuIds.length > 0) {
      await client.query(`SELECT id FROM menu_items WHERE id = ANY($1::int[]) FOR UPDATE`, [
        requestedMenuIds,
      ]);
    }

    const quote = await quoteOrder(client, { items, serviceAreaId, couponCode });

    if (couponCode && couponCode.trim() && quote.couponError) {
      const err = new Error(quote.couponError);
      err.status = 400;
      throw err;
    }

    const orderCode = generateOrderCode();

    let pixCharge = null;
    if (paymentMethod === 'PIX') {
      const settings = await getStorePixSettings(client);
      if (settings?.pix_enabled && settings?.pix_key) {
        pixCharge = await generatePixCharge({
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

    const { rows: orderRows } = await client.query(
      `INSERT INTO orders (
        order_code, customer_name, customer_phone, service_area_id,
        neighborhood_snapshot, address_street, address_number, address_complement,
        payment_method, pix_payload, pix_txid, notes, coupon_id, coupon_code_snapshot,
        subtotal, delivery_fee, discount_amount, total, status, stock_deducted
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,'PENDENTE',TRUE)
      RETURNING *`,
      [
        orderCode,
        customerName.trim(),
        customerPhone.trim(),
        quote.serviceArea.id,
        quote.serviceArea.neighborhood,
        addressStreet.trim(),
        addressNumber.trim(),
        addressComplement?.trim() || null,
        paymentMethod,
        pixCharge?.payload || null,
        pixCharge?.txid || null,
        notes?.trim() || null,
        quote.coupon ? quote.coupon.id : null,
        quote.coupon ? quote.coupon.code : null,
        quote.subtotal,
        quote.deliveryFee,
        quote.discountAmount,
        quote.total,
      ]
    );

    const order = orderRows[0];
    const insertedItems = [];

    for (const line of quote.items) {
      const { rows: itemRows } = await client.query(
        `INSERT INTO order_items (
          order_id, menu_item_id, item_name_snapshot, unit_price_snapshot, quantity, line_total
        ) VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING *`,
        [
          order.id,
          line.menuItem.id,
          line.menuItem.name,
          line.unitPrice,
          line.quantity,
          line.lineTotal,
        ]
      );
      insertedItems.push(itemRows[0]);
    }

    if (quote.coupon) {
      await client.query(
        `UPDATE coupons SET used_count = used_count + 1 WHERE id = $1`,
        [quote.coupon.id]
      );
    }

    const { touchedStockIds } = await adjustStockForOrder(client, order.id, insertedItems, 'DEDUCT');
    await enqueueAvailabilitySyncForMenuItems(
      client,
      insertedItems.map((i) => i.menu_item_id)
    );
    await recalculateStockImpact(client, touchedStockIds);

    return {
      ...order,
      items: insertedItems,
      estimatedMinutes: quote.serviceArea.estimated_minutes,
      pix: pixCharge,
    };
  });
}

/**
 * Update order status and handle stock return on cancellation or re-deduction if re-activated.
 */
export async function updateOrderStatus(db, orderId, newStatus) {
  if (!ORDER_STATUSES.includes(newStatus)) {
    const err = new Error('Status de pedido inválido.');
    err.status = 400;
    throw err;
  }

  return withTransaction(db, async (client) => {
    const { rows } = await client.query(`SELECT * FROM orders WHERE id = $1 FOR UPDATE`, [orderId]);
    if (rows.length === 0) {
      const err = new Error('Pedido não encontrado.');
      err.status = 404;
      throw err;
    }
    const order = rows[0];

    const { rows: orderItems } = await client.query(
      `SELECT * FROM order_items WHERE order_id = $1`,
      [order.id]
    );

    let stockDeducted = order.stock_deducted;
    let touchedStockIds = [];

    if (newStatus === 'CANCELADO' && order.stock_deducted) {
      ({ touchedStockIds } = await adjustStockForOrder(client, order.id, orderItems, 'RETURN'));
      stockDeducted = false;
    } else if (order.status === 'CANCELADO' && newStatus !== 'CANCELADO' && !order.stock_deducted) {
      ({ touchedStockIds } = await adjustStockForOrder(client, order.id, orderItems, 'DEDUCT'));
      stockDeducted = true;
    }

    const { rows: updated } = await client.query(
      `UPDATE orders
       SET status = $1, stock_deducted = $2, updated_at = NOW()
       WHERE id = $3
       RETURNING *`,
      [newStatus, stockDeducted, order.id]
    );

    await enqueueAvailabilitySyncForMenuItems(
      client,
      orderItems.map((i) => i.menu_item_id)
    );
    await recalculateStockImpact(client, touchedStockIds);

    return {
      ...updated[0],
      items: orderItems,
    };
  });
}
