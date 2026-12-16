import crypto from 'node:crypto';
import { withTransaction } from '../../db/pool.js';
import { roundCurrency } from '../couponService.js';
import { adjustStockForOrder, updateOrderStatus } from '../orderService.js';
import * as ifoodAdapter from './ifoodAdapter.js';
import * as queroDeliveryAdapter from './queroDeliveryAdapter.js';
import {
  calculateChannelPrice,
  computeEffectiveAvailability,
  enqueueAvailabilitySyncForMenuItems,
  recalculateStockImpact,
} from './sharedInventoryService.js';

export const CHANNEL_PROVIDERS = ['IFOOD', 'QUERO_DELIVERY'];
export const RECEIVE_MODES = ['WEBHOOK', 'POLLING', 'HYBRID'];

export function normalizeProvider(raw) {
  const key = String(raw || '').trim().toUpperCase().replace(/-/g, '_');
  if (!CHANNEL_PROVIDERS.includes(key)) {
    const err = new Error('Canal de integração não suportado.');
    err.status = 400;
    throw err;
  }
  return key;
}

export function getAdapter(provider) {
  const clean = normalizeProvider(provider);
  return clean === 'IFOOD' ? ifoodAdapter : queroDeliveryAdapter;
}

function sanitizeIntegration(row) {
  if (!row) return null;
  const creds = row.credentials_json || {};
  return {
    id: row.id,
    provider: row.provider,
    display_name: row.display_name,
    enabled: Boolean(row.enabled),
    sandbox_mode: Boolean(row.sandbox_mode),
    receive_mode: row.receive_mode,
    merchant_id: row.merchant_id || '',
    hasWebhookSecret: Boolean(row.webhook_secret),
    hasCredentials: Boolean(creds.clientId || creds.clientSecret || creds.apiToken),
    clientIdPreview: creds.clientId ? `${String(creds.clientId).slice(0, 6)}...` : '',
    commission_pct: Number(row.commission_pct || 0),
    safety_buffer: Number(row.safety_buffer ?? 2),
    resume_margin: Number(row.resume_margin ?? 2),
    auto_accept: Boolean(row.auto_accept),
    auto_pause_out_of_stock: Boolean(row.auto_pause_out_of_stock),
    last_poll_at: row.last_poll_at,
    last_webhook_at: row.last_webhook_at,
    last_error: row.last_error,
    updated_at: row.updated_at,
  };
}

export async function listIntegrations(db, tenantId = 1) {
  const [integrationsRes, queueRes, eventsRes] = await Promise.all([
    db.query(`SELECT * FROM channel_integrations WHERE tenant_id = $1 ORDER BY id ASC`, [tenantId]),
    db.query(
      `SELECT q.*, ci.provider, ci.display_name, mi.name AS menu_item_name
       FROM channel_sync_queue q
       JOIN channel_integrations ci ON ci.id = q.integration_id
       LEFT JOIN menu_items mi ON mi.id = q.menu_item_id
       WHERE q.tenant_id = $1
       ORDER BY q.created_at DESC
       LIMIT 25`,
      [tenantId]
    ),
    db.query(
      `SELECT id, provider, external_event_id, external_order_id, event_type, source_mode, processed_at, ack_sent_at, created_at
       FROM channel_events
       WHERE tenant_id = $1
       ORDER BY created_at DESC
       LIMIT 25`,
      [tenantId]
    ),
  ]);

  return {
    integrations: integrationsRes.rows.map(sanitizeIntegration),
    syncQueue: queueRes.rows,
    recentEvents: eventsRes.rows,
  };
}

export async function updateIntegration(db, rawProvider, payload = {}, tenantId = 1) {
  const provider = normalizeProvider(rawProvider);
  const { rows: existingRows } = await db.query(
    `SELECT * FROM channel_integrations WHERE provider = $1 AND tenant_id = $2 LIMIT 1`,
    [provider, tenantId]
  );
  if (existingRows.length === 0) {
    const err = new Error('Integração não encontrada.');
    err.status = 404;
    throw err;
  }
  const existing = existingRows[0];

  const receiveMode = payload.receiveMode
    ? String(payload.receiveMode).toUpperCase()
    : existing.receive_mode;
  if (!RECEIVE_MODES.includes(receiveMode)) {
    const err = new Error('Modo de recepção inválido. Use WEBHOOK, POLLING ou HYBRID.');
    err.status = 400;
    throw err;
  }

  const nextCreds = { ...(existing.credentials_json || {}) };
  if (payload.clientId !== undefined && String(payload.clientId).trim() !== '') {
    nextCreds.clientId = String(payload.clientId).trim();
  }
  if (payload.clientSecret !== undefined && String(payload.clientSecret).trim() !== '') {
    nextCreds.clientSecret = String(payload.clientSecret).trim();
  }
  if (payload.apiToken !== undefined && String(payload.apiToken).trim() !== '') {
    nextCreds.apiToken = String(payload.apiToken).trim();
  }

  const nextWebhookSecret =
    payload.webhookSecret !== undefined && String(payload.webhookSecret).trim() !== ''
      ? String(payload.webhookSecret).trim()
      : existing.webhook_secret;

  const { rows } = await db.query(
    `UPDATE channel_integrations
     SET enabled = $1,
         sandbox_mode = $2,
         receive_mode = $3,
         merchant_id = $4,
         webhook_secret = $5,
         credentials_json = $6::jsonb,
         commission_pct = $7,
         safety_buffer = $8,
         resume_margin = $9,
         auto_accept = $10,
         auto_pause_out_of_stock = $11,
         last_error = NULL,
         updated_at = NOW()
     WHERE provider = $12 AND tenant_id = $13
     RETURNING *`,
    [
      payload.enabled !== undefined ? Boolean(payload.enabled) : existing.enabled,
      payload.sandboxMode !== undefined ? Boolean(payload.sandboxMode) : existing.sandbox_mode,
      receiveMode,
      payload.merchantId !== undefined ? String(payload.merchantId).trim() || null : existing.merchant_id,
      nextWebhookSecret,
      JSON.stringify(nextCreds),
      payload.commissionPct !== undefined ? Math.max(0, Number(payload.commissionPct) || 0) : existing.commission_pct,
      payload.safetyBuffer !== undefined ? Math.max(0, Math.round(Number(payload.safetyBuffer) || 0)) : existing.safety_buffer,
      payload.resumeMargin !== undefined ? Math.max(0, Math.round(Number(payload.resumeMargin) || 0)) : existing.resume_margin,
      payload.autoAccept !== undefined ? Boolean(payload.autoAccept) : existing.auto_accept,
      payload.autoPauseOutOfStock !== undefined
        ? Boolean(payload.autoPauseOutOfStock)
        : existing.auto_pause_out_of_stock,
      provider,
      tenantId,
    ]
  );

  if (provider === 'IFOOD') {
    ifoodAdapter.clearTokenCache(rows[0].id);
  }

  return sanitizeIntegration(rows[0]);
}

function generateChannelOrderCode(provider) {
  const prefix = provider === 'IFOOD' ? 'IFD' : 'QRD';
  return `${prefix}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

/**
 * Idempotently ingest a marketplace event (from Webhook, Polling, or Sandbox Simulator).
 */
export async function ingestChannelEvent(
  db,
  {
    provider: rawProvider,
    externalEventId,
    externalOrderId,
    eventType,
    sourceMode = 'WEBHOOK',
    payload = {},
    tenantId = 1,
  }
) {
  const provider = normalizeProvider(rawProvider);
  const cleanEventId = String(externalEventId || '').trim() || `evt-${crypto.randomBytes(6).toString('hex')}`;
  const cleanEventType = String(eventType || 'PLACED').toUpperCase();

  const { rows: insertedEvents } = await db.query(
    `INSERT INTO channel_events (provider, external_event_id, external_order_id, event_type, source_mode, payload_json, tenant_id)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
     ON CONFLICT (tenant_id, provider, external_event_id) DO NOTHING
     RETURNING *`,
    [
      provider,
      cleanEventId,
      externalOrderId ? String(externalOrderId) : null,
      cleanEventType,
      sourceMode,
      JSON.stringify(payload),
      tenantId,
    ]
  );

  let eventRecord = insertedEvents[0];
  if (!eventRecord) {
    const { rows: existingEvents } = await db.query(
      `SELECT * FROM channel_events WHERE provider = $1 AND external_event_id = $2 AND tenant_id = $3 LIMIT 1`,
      [provider, cleanEventId, tenantId]
    );
    const existing = existingEvents[0];
    if (!existing || existing.processed_at) {
      return { duplicate: true, eventId: cleanEventId };
    }
    eventRecord = existing;
  }

  if (sourceMode === 'WEBHOOK') {
    await db.query(
      `UPDATE channel_integrations SET last_webhook_at = NOW(), last_error = NULL WHERE provider = $1 AND tenant_id = $2`,
      [provider, tenantId]
    );
  }

  if (cleanEventType === 'CANCELLED' || cleanEventType === 'ORDER_CANCELLED') {
    const extOrderId = String(externalOrderId || payload.externalOrderId || '');
    if (extOrderId) {
      const { rows: existingOrders } = await db.query(
        `SELECT id, status FROM orders WHERE source_channel = $1 AND external_order_id = $2 AND tenant_id = $3 LIMIT 1`,
        [provider, extOrderId, tenantId]
      );
      if (existingOrders.length > 0 && existingOrders[0].status !== 'CANCELADO') {
        const canceled = await updateOrderStatus(db, existingOrders[0].id, 'CANCELADO', tenantId);
        await db.query(`UPDATE channel_events SET processed_at = NOW() WHERE id = $1`, [eventRecord.id]);
        return { duplicate: false, order: canceled, event: eventRecord };
      }
    }
    await db.query(`UPDATE channel_events SET processed_at = NOW() WHERE id = $1`, [eventRecord.id]);
    return { duplicate: false, event: eventRecord };
  }

  if (!['PLACED', 'ORDER_CREATED', 'NEW_ORDER'].includes(cleanEventType)) {
    await db.query(`UPDATE channel_events SET processed_at = NOW() WHERE id = $1`, [eventRecord.id]);
    return { duplicate: false, event: eventRecord };
  }

  const extOrderId = String(externalOrderId || payload.externalOrderId || cleanEventId);

  const txResult = await withTransaction(db, async (client) => {
    const { rows: dupOrders } = await client.query(
      `SELECT * FROM orders WHERE source_channel = $1 AND external_order_id = $2 AND tenant_id = $3 LIMIT 1`,
      [provider, extOrderId, tenantId]
    );
    if (dupOrders.length > 0) {
      await client.query(`UPDATE channel_events SET processed_at = NOW() WHERE id = $1`, [eventRecord.id]);
      return { duplicate: true, order: dupOrders[0], queuedSyncs: [] };
    }

    const { rows: intRows } = await client.query(
      `SELECT * FROM channel_integrations WHERE provider = $1 AND tenant_id = $2 LIMIT 1`,
      [provider, tenantId]
    );
    const integration = intRows[0];

    const rawItems = Array.isArray(payload.items) ? payload.items : [];
    const menuIds = [...new Set(rawItems.map((i) => Number(i.menuItemId)).filter(Boolean))];

    const menuMap = new Map();
    const ingMap = new Map();

    if (menuIds.length > 0) {
      const { rows: lockedMenus } = await client.query(
        `SELECT * FROM menu_items WHERE id = ANY($1::int[]) AND tenant_id = $2 ORDER BY id FOR UPDATE`,
        [menuIds, tenantId]
      );
      for (const m of lockedMenus) menuMap.set(m.id, m);

      const { rows: lockedIngs } = await client.query(
        `SELECT mii.*, si.quantity AS stock_quantity
         FROM menu_item_ingredients mii
         JOIN stock_items si ON si.id = mii.stock_item_id
         WHERE mii.menu_item_id = ANY($1::int[]) AND si.tenant_id = $2
         ORDER BY si.id
         FOR UPDATE OF si`,
        [menuIds, tenantId]
      );
      for (const ing of lockedIngs) {
        if (!ingMap.has(ing.menu_item_id)) ingMap.set(ing.menu_item_id, []);
        ingMap.get(ing.menu_item_id).push(ing);
      }
    }

    let stockConflict = false;
    let subtotal = 0;
    const resolvedLines = [];
    const totalQtyByMenuId = new Map();

    for (const item of rawItems) {
      const qty = Math.max(1, Math.round(Number(item.quantity) || 1));
      const menuItem = item.menuItemId ? menuMap.get(Number(item.menuItemId)) : null;

      if (menuItem) {
        const nextTotalQty = (totalQtyByMenuId.get(menuItem.id) || 0) + qty;
        totalQtyByMenuId.set(menuItem.id, nextTotalQty);
        const availability = computeEffectiveAvailability(menuItem, ingMap.get(menuItem.id) || []);
        if (availability.marketplaceUnits < nextTotalQty) {
          stockConflict = true;
        }
      }

      const unitPrice = roundCurrency(
        item.unitPrice !== undefined
          ? item.unitPrice
          : menuItem
          ? calculateChannelPrice(menuItem.sale_price, integration?.commission_pct)
          : 0
      );
      const lineTotal = roundCurrency(unitPrice * qty);
      subtotal = roundCurrency(subtotal + lineTotal);

      resolvedLines.push({
        menuItemId: menuItem ? menuItem.id : null,
        name: item.name || menuItem?.name || 'Item externo',
        unitPrice,
        quantity: qty,
        lineTotal,
      });
    }

    const deliveryFee = roundCurrency(payload.deliveryFee || 0);
    const discountAmount = roundCurrency(payload.discountAmount || 0);
    const total = roundCurrency(Math.max(0, subtotal + deliveryFee - discountAmount));
    const initialStatus = integration?.auto_accept ? 'CONFIRMADO' : 'PENDENTE';
    const orderCode = generateChannelOrderCode(provider);

    const { rows: orderRows } = await client.query(
      `INSERT INTO orders (
        order_code, customer_name, customer_phone, service_area_id,
        neighborhood_snapshot, address_street, address_number, address_complement,
        payment_method, notes, subtotal, delivery_fee, discount_amount, total,
        status, stock_deducted, source_channel, external_order_id, external_display_id, stock_conflict, tenant_id
      ) VALUES ($1,$2,$3,NULL,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,TRUE,$15,$16,$17,$18,$19)
      RETURNING *`,
      [
        orderCode,
        String(payload.customerName || `Cliente ${provider}`).trim(),
        String(payload.customerPhone || 'Não informado').trim(),
        String(payload.neighborhood || 'Entrega Marketplace').trim(),
        String(payload.addressStreet || 'Endereço via plataforma').trim(),
        String(payload.addressNumber || 'S/N').trim(),
        payload.addressComplement ? String(payload.addressComplement).trim() : null,
        String(payload.paymentMethod || provider).trim(),
        payload.notes ? String(payload.notes).trim() : null,
        subtotal,
        deliveryFee,
        discountAmount,
        total,
        initialStatus,
        provider,
        extOrderId,
        payload.displayId ? String(payload.displayId) : orderCode,
        stockConflict,
        tenantId,
      ]
    );

    const order = orderRows[0];
    const insertedItems = [];

    for (const line of resolvedLines) {
      const { rows: itemRows } = await client.query(
        `INSERT INTO order_items (
          order_id, menu_item_id, item_name_snapshot, unit_price_snapshot, quantity, line_total
        ) VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING *`,
        [order.id, line.menuItemId, line.name, line.unitPrice, line.quantity, line.lineTotal]
      );
      insertedItems.push(itemRows[0]);
    }

    const { touchedStockIds } = await adjustStockForOrder(
      client,
      order.id,
      insertedItems,
      'DEDUCT',
      tenantId,
      { allowNegativeOverride: true }
    );
    await client.query(
      `INSERT INTO order_status_history (
        tenant_id, order_id, from_status, to_status, reason, actor_user_id, actor_name, source
      ) VALUES ($1, $2, NULL, $3, $4, NULL, $5, $6)`,
      [
        tenantId,
        order.id,
        initialStatus,
        `Pedido importado via ${provider}`,
        provider,
        provider,
      ]
    );
    const directSyncs = await enqueueAvailabilitySyncForMenuItems(
      client,
      insertedItems.map((i) => i.menu_item_id),
      tenantId
    );
    const cascadeSyncs = await recalculateStockImpact(client, touchedStockIds, tenantId);
    const queuedSyncs = [...directSyncs, ...cascadeSyncs];

    await client.query(`UPDATE channel_events SET processed_at = NOW() WHERE id = $1`, [eventRecord.id]);

    return {
      duplicate: false,
      order: { ...order, items: insertedItems },
      queuedSyncs,
    };
  });

  return txResult;
}

/**
 * Create a realistic sandbox external order to test shared inventory and outbox sync live.
 */
export async function simulateSandboxOrder(db, rawProvider, options = {}, tenantId = 1) {
  const provider = normalizeProvider(rawProvider);
  const { rows: intRows } = await db.query(
    `SELECT * FROM channel_integrations WHERE provider = $1 AND tenant_id = $2 LIMIT 1`,
    [provider, tenantId]
  );
  const integration = intRows[0];

  let targetItem = null;
  if (options.menuItemId) {
    const { rows } = await db.query(
      `SELECT * FROM menu_items WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
      [Number(options.menuItemId), tenantId]
    );
    targetItem = rows[0] || null;
  } else {
    const { rows } = await db.query(
      `SELECT * FROM menu_items WHERE tenant_id = $1 ORDER BY available DESC, prepared_quantity DESC, id ASC LIMIT 1`,
      [tenantId]
    );
    targetItem = rows[0] || null;
  }

  if (!targetItem) {
    const err = new Error('Cadastre ao menos um produto no cardápio para simular pedidos externos.');
    err.status = 400;
    throw err;
  }

  const quantity = Math.max(1, Math.round(Number(options.quantity) || 1));
  const extOrderId = `sim-${provider.toLowerCase()}-${crypto.randomBytes(3).toString('hex')}`;
  const unitPrice = calculateChannelPrice(targetItem.sale_price, integration?.commission_pct || 0);

  return ingestChannelEvent(db, {
    provider,
    externalEventId: `evt-${extOrderId}`,
    externalOrderId: extOrderId,
    eventType: 'PLACED',
    sourceMode: integration?.receive_mode === 'WEBHOOK' ? 'WEBHOOK' : 'POLLING',
    tenantId,
    payload: {
      externalOrderId: extOrderId,
      displayId: `#${Math.floor(1000 + Math.random() * 9000)}`,
      customerName: options.customerName || `Cliente Sandbox (${integration?.display_name || provider})`,
      customerPhone: '(11) 99999-0000',
      neighborhood: 'Vila Madalena',
      addressStreet: 'Rua Harmonia',
      addressNumber: '240',
      paymentMethod: provider === 'IFOOD' ? 'IFOOD_ONLINE' : 'QUERO_ONLINE',
      deliveryFee: 7.0,
      items: [
        {
          menuItemId: targetItem.id,
          name: targetItem.name,
          quantity,
          unitPrice,
        },
      ],
    },
  });
}

/**
 * Drain pending outbox sync tasks and run polling cycle when configured.
 */
export async function syncChannelNow(db, rawProvider, fetcher = globalThis.fetch, tenantId = 1) {
  const provider = normalizeProvider(rawProvider);
  const { rows: intRows } = await db.query(
    `SELECT * FROM channel_integrations WHERE provider = $1 AND tenant_id = $2 LIMIT 1`,
    [provider, tenantId]
  );
  if (intRows.length === 0) {
    const err = new Error('Integração não encontrada.');
    err.status = 404;
    throw err;
  }
  const integration = intRows[0];
  const adapter = getAdapter(provider);

  const { rows: pendingTasks } = await db.query(
    `SELECT * FROM channel_sync_queue
     WHERE integration_id = $1 AND status = 'PENDING'
     ORDER BY created_at ASC
     LIMIT 30`,
    [integration.id]
  );

  let syncedCount = 0;
  let failedCount = 0;

  for (const task of pendingTasks) {
    try {
      await adapter.syncItemAvailability(integration, task.payload_json, fetcher);
      await db.query(
        `UPDATE channel_sync_queue
         SET status = 'DONE', attempts = attempts + 1, processed_at = NOW(), last_error = NULL
         WHERE id = $1`,
        [task.id]
      );
      if (task.menu_item_id) {
        await db.query(
          `UPDATE channel_menu_mappings
           SET sync_status = 'SYNCED', last_synced_at = NOW()
           WHERE integration_id = $1 AND menu_item_id = $2`,
          [integration.id, task.menu_item_id]
        );
      }
      syncedCount += 1;
    } catch (err) {
      failedCount += 1;
      await db.query(
        `UPDATE channel_sync_queue
         SET status = 'FAILED', attempts = attempts + 1, last_error = $2
         WHERE id = $1`,
        [task.id, err.message]
      );
    }
  }

  let polledCount = 0;
  if (integration.enabled && integration.receive_mode !== 'WEBHOOK') {
    try {
      const events = await adapter.pollEvents(integration, fetcher);
      const ackIds = [];
      for (const evt of events) {
        const extId = evt.id || evt.eventId;
        const extOrderId = evt.orderId || evt.order_id;
        let details = evt.payload || evt;
        if (!details.items && extOrderId && !integration.sandbox_mode) {
          const fetchedOrder = await adapter.getOrderDetails(integration, extOrderId, fetcher);
          if (fetchedOrder) details = fetchedOrder;
        }
        await ingestChannelEvent(db, {
          provider,
          externalEventId: extId,
          externalOrderId: extOrderId,
          eventType: evt.code || evt.fullCode || evt.eventType || 'PLACED',
          sourceMode: 'POLLING',
          tenantId,
          payload: details,
        });
        if (extId) ackIds.push(extId);
        polledCount += 1;
      }
      if (ackIds.length > 0) {
        await adapter.ackEvents(integration, ackIds, fetcher);
        await db.query(
          `UPDATE channel_events SET ack_sent_at = NOW()
           WHERE provider = $1 AND tenant_id = $2 AND external_event_id = ANY($3::text[])`,
          [provider, tenantId, ackIds]
        );
      }
      await db.query(
        `UPDATE channel_integrations SET last_poll_at = NOW(), last_error = NULL WHERE id = $1`,
        [integration.id]
      );
    } catch (err) {
      await db.query(
        `UPDATE channel_integrations SET last_poll_at = NOW(), last_error = $2 WHERE id = $1`,
        [integration.id, err.message]
      );
    }
  } else {
    await db.query(`UPDATE channel_integrations SET last_poll_at = NOW() WHERE id = $1`, [
      integration.id,
    ]);
  }

  return {
    provider,
    syncedCount,
    failedCount,
    polledCount,
  };
}

export async function syncAllEnabledChannels(db, fetcher = globalThis.fetch, tenantId = null) {
  const hasTenant = Number.isInteger(Number(tenantId)) && Number(tenantId) > 0;
  const { rows } = await db.query(
    `SELECT provider, tenant_id FROM channel_integrations
     WHERE enabled = TRUE ${hasTenant ? 'AND tenant_id = $1' : ''}
     ORDER BY id ASC`,
    hasTenant ? [Number(tenantId)] : []
  );
  const results = [];
  for (const row of rows) {
    results.push(await syncChannelNow(db, row.provider, fetcher, row.tenant_id ?? 1));
  }
  return results;
}

export async function propagateOrderStatusToChannel(
  db,
  order,
  newStatus,
  fetcher = globalThis.fetch,
  tenantId = order?.tenant_id ?? 1
) {
  if (!order?.source_channel || order.source_channel === 'DOCIE' || !order.external_order_id) {
    return { skipped: true };
  }

  let integrationId = null;
  try {
    const { rows } = await db.query(
      `SELECT * FROM channel_integrations WHERE provider = $1 AND tenant_id = $2 LIMIT 1`,
      [order.source_channel, tenantId]
    );
    const integration = rows[0];
    if (!integration || !integration.enabled) return { skipped: true };
    integrationId = integration.id;

    const adapter = getAdapter(order.source_channel);
    const result = await adapter.pushOrderStatus(integration, order.external_order_id, newStatus, fetcher);
    await db.query(`UPDATE channel_integrations SET last_error = NULL WHERE id = $1`, [integration.id]);
    return result;
  } catch (err) {
    if (integrationId) {
      await db.query(`UPDATE channel_integrations SET last_error = $2 WHERE id = $1`, [
        integrationId,
        err.message,
      ]).catch(() => {});
    } else {
      await db.query(
        `UPDATE channel_integrations SET last_error = $2 WHERE provider = $1 AND tenant_id = $3`,
        [order.source_channel, err.message, tenantId]
      ).catch(() => {});
    }
    return { error: err.message };
  }
}
