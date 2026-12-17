import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Router } from 'express';
import { withTransaction } from '../db/pool.js';
import { ROLE_GROUPS, createAuthenticate, requireRoles } from '../middleware/authMiddleware.js';
import {
  createCategory,
  deleteCategory,
  enrichMenuItemsWithCosts,
  ensureCategory,
  getOptionGroupsByMenuItemIds,
  listCategories,
  replaceMenuOptionGroups,
  updateCategory,
} from '../services/catalogService.js';
import {
  countWebhookFailureAlerts,
  exportReportCsv,
  getProductsReport,
  getSalesReport,
  getStockReport,
  getWebhookFailureAlerts,
  resolvePeriodRange,
} from '../services/reportService.js';
import { roundCurrency } from '../services/couponService.js';
import {
  archiveOrDeleteStockItem,
  createStockItem,
  getLowStockAlerts,
  listStockMovements,
  recordStockMovement,
  updateStockItem,
} from '../services/stockService.js';
import {
  listIntegrations,
  propagateOrderStatusToChannel,
  simulateSandboxOrder,
  syncChannelNow,
  updateIntegration,
} from '../services/channels/channelSyncService.js';
import {
  buildOrderEmailContent,
  dispatchOrderLifecycleEmail,
  sendTransactionalEmail,
} from '../services/integrations/emailProvider.js';
import { uploadImageWithAdapter } from '../services/integrations/imageStorageProvider.js';
import { getExternalIntegrationMetrics } from '../services/integrations/integrationCore.js';
import {
  INVENTORY_MODES,
  enqueueAvailabilitySyncForMenuItems,
  recalculateStockImpact,
} from '../services/channels/sharedInventoryService.js';
import {
  ALLOWED_FULFILLMENT_TYPES,
  ORDER_STATUSES,
  cancelOrder,
  getAllowedNextStatuses,
  getOrderDetail,
  getOrderStatusHistory,
  updateOrderStatus,
} from '../services/orderService.js';
import {
  cancelGatewayPayment,
  createPaymentSession,
  formatPaymentSummary,
  getOrderPayments,
  getPaymentDetail,
  getPaymentProviderConfig,
  refundGatewayPayment,
  syncPaymentStatus,
  updatePaymentProviderConfig,
} from '../services/payments/paymentService.js';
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

function resolveAdminRouteRoles(method, reqPath) {
  const normalizedPath =
    String(reqPath || '/')
      .toLowerCase()
      .replace(/\/+/g, '/')
      .replace(/\/$/, '') || '/';

  if (
    normalizedPath.startsWith('/settings') ||
    normalizedPath.startsWith('/integrations') ||
    normalizedPath.startsWith('/observability')
  ) {
    return ROLE_GROUPS.ADMIN_ONLY;
  }
  const isStaffAllowed =
    (method === 'GET' &&
      (normalizedPath === '/dashboard' ||
        normalizedPath === '/orders' ||
        /^\/orders\/[^/]+(?:\/history|\/payments)?$/.test(normalizedPath) ||
        /^\/payments\/[^/]+$/.test(normalizedPath) ||
        normalizedPath === '/stock' ||
        normalizedPath === '/stock/alerts' ||
        normalizedPath === '/menu' ||
        normalizedPath === '/categories')) ||
    (method === 'PATCH' &&
      (/^\/orders\/[^/]+\/status$/.test(normalizedPath) ||
        /^\/menu\/[^/]+\/prepared-quantity$/.test(normalizedPath))) ||
    (method === 'POST' &&
      (/^\/orders\/[^/]+\/cancel$/.test(normalizedPath) ||
        /^\/payments\/[^/]+\/sync$/.test(normalizedPath)));
  return isStaffAllowed ? ROLE_GROUPS.STAFF : ROLE_GROUPS.MANAGEMENT;
}

function getRequestActor(req) {
  return {
    id: req.user?.sub || null,
    name: req.user?.name || req.user?.email || 'Admin',
  };
}

function parsePositiveIntId(raw, label = 'ID') {
  const num = Number(raw);
  if (!Number.isInteger(num) || num <= 0) {
    const err = new Error(`${label} inválido.`);
    err.status = 400;
    err.code = 'VALIDATION_ERROR';
    throw err;
  }
  return num;
}

const passthrough = (_req, _res, next) => next();

export function createAdminRouter(db, options = {}) {
  const router = Router();
  const config = options.config || {};
  const rateLimiters = options.rateLimiters || {};
  const fetcher = options.fetcher || globalThis.fetch;
  const disableLocalUploads = Boolean(options.disableLocalUploads);
  const uploadsDir = options.uploadsDir || resolveFallbackUploadsDir();
  const authenticate = createAuthenticate({
    getJwtSecret: () => config.jwtSecret,
    revocationStore: options.revocationStore,
    allowedOrigins: options.allowedOrigins,
  });

  router.use(authenticate);
  router.use('/settings', requireRoles(ROLE_GROUPS.ADMIN_ONLY));
  router.use('/integrations', requireRoles(ROLE_GROUPS.ADMIN_ONLY));
  router.use((req, res, next) => requireRoles(resolveAdminRouteRoles(req.method, req.path))(req, res, next));

  // Image upload for menu items (uses ImageStorageProvider: LOCAL_PG default or CLOUDINARY signed + fallback)
  router.post('/uploads/image', async (req, res, next) => {
    try {
      const result = await uploadImageWithAdapter(db, {
        dataUrl: req.body?.dataUrl,
        tenantId: req.tenantId,
        uploadsDir,
        disableLocalUploads,
        config,
        fetcher,
      });

      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  // Dashboard metrics
  router.get('/dashboard', async (req, res, next) => {
    try {
      const tenantId = req.tenantId;
      const period = resolvePeriodRange({
        preset: req.query.preset,
        from: req.query.from,
        to: req.query.to,
        defaultPreset: 'all',
      });
      const orderParams = [tenantId];
      const dateClause = period.isAllTime
        ? ''
        : (() => {
            orderParams.push(period.fromIso, period.toIso);
            return ' AND created_at >= $2 AND created_at <= $3';
          })();

      const [ordersRes, revenueRes, lowStockRes, promoStockRes, suggestionsRes, webhookAlerts] =
        await Promise.all([
          db.query(
            `SELECT status, COUNT(*)::int AS count
             FROM orders
             WHERE tenant_id = $1${dateClause}
             GROUP BY status`,
            orderParams
          ),
          db.query(
            `SELECT
               COALESCE(SUM(CASE WHEN status <> 'CANCELADO' THEN total ELSE 0 END), 0) AS total_revenue,
               COALESCE(SUM(CASE WHEN status <> 'CANCELADO' AND payment_status = 'APROVADO' THEN total ELSE 0 END), 0) AS paid_revenue,
               COUNT(CASE WHEN status <> 'CANCELADO' THEN 1 END)::int AS active_orders_count,
               COUNT(CASE WHEN status = 'PENDENTE' THEN 1 END)::int AS pending_orders_count,
               COUNT(CASE WHEN status = 'CANCELADO' THEN 1 END)::int AS cancelled_orders_count
             FROM orders
             WHERE tenant_id = $1${dateClause}`,
            orderParams
          ),
          db.query(
            `SELECT COUNT(*)::int AS low_stock_count
             FROM stock_items
             WHERE quantity <= min_quantity AND COALESCE(active, TRUE) = TRUE AND tenant_id = $1`,
            [tenantId]
          ),
          db.query(
            `SELECT COUNT(*)::int AS promo_found_count
             FROM stock_items
             WHERE is_promotion_found = TRUE AND COALESCE(active, TRUE) = TRUE AND tenant_id = $1`,
            [tenantId]
          ),
          db.query(
            `SELECT COUNT(*)::int AS pending_suggestions_count
             FROM price_suggestions
             WHERE status = 'PENDING' AND tenant_id = $1`,
            [tenantId]
          ),
          countWebhookFailureAlerts(db, tenantId, { hours: 24 }),
        ]);

      const revRow = revenueRes.rows[0] || {};
      const activeCount = Number(revRow.active_orders_count || 0);
      const totalRevenue = roundCurrency(revRow.total_revenue || 0);
      const averageTicket = activeCount > 0 ? roundCurrency(totalRevenue / activeCount) : 0;

      res.json({
        ordersByStatus: ordersRes.rows,
        revenue: {
          total_revenue: revRow.total_revenue,
          active_orders_count: activeCount,
          pending_orders_count: Number(revRow.pending_orders_count || 0),
        },
        averageTicket,
        paidRevenue: roundCurrency(revRow.paid_revenue || 0),
        cancelledOrdersCount: Number(revRow.cancelled_orders_count || 0),
        webhookAlertsCount: webhookAlerts,
        period,
        lowStockCount: lowStockRes.rows[0].low_stock_count,
        promoFoundCount: promoStockRes.rows[0].promo_found_count,
        pendingSuggestionsCount: suggestionsRes.rows[0].pending_suggestions_count,
      });
    } catch (err) {
      next(err);
    }
  });

  // --- REPORTS & OBSERVABILITY ---
  router.get('/reports/sales', async (req, res, next) => {
    try {
      const report = await getSalesReport(db, req.tenantId, {
        preset: req.query.preset,
        from: req.query.from,
        to: req.query.to,
      });
      res.json(report);
    } catch (err) {
      next(err);
    }
  });

  router.get('/reports/products', async (req, res, next) => {
    try {
      const report = await getProductsReport(db, req.tenantId, {
        preset: req.query.preset,
        from: req.query.from,
        to: req.query.to,
      });
      res.json(report);
    } catch (err) {
      next(err);
    }
  });

  router.get('/reports/stock', async (req, res, next) => {
    try {
      const report = await getStockReport(db, req.tenantId, {
        preset: req.query.preset,
        from: req.query.from,
        to: req.query.to,
      });
      res.json(report);
    } catch (err) {
      next(err);
    }
  });

  router.get('/reports/export', async (req, res, next) => {
    try {
      const { filename, contentType, csv } = await exportReportCsv(db, req.tenantId, {
        type: req.query.type || 'sales',
        preset: req.query.preset,
        from: req.query.from,
        to: req.query.to,
      });
      res.setHeader('Content-Type', contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(csv);
    } catch (err) {
      next(err);
    }
  });

  router.get('/observability', async (req, res, next) => {
    try {
      const hours = req.query.hours;
      const [webhookAlerts, integrationMetrics] = await Promise.all([
        getWebhookFailureAlerts(db, req.tenantId, { hours }),
        getExternalIntegrationMetrics(db, req.tenantId, {
          config,
          windowHours: hours,
        }),
      ]);
      const httpMetrics = options.metricsCollector?.snapshot
        ? options.metricsCollector.snapshot({ tenantId: req.tenantId })
        : null;

      res.json({
        http: httpMetrics,
        webhookAlerts,
        externalIntegrations: integrationMetrics,
        process: {
          uptimeSeconds: Math.floor(process.uptime()),
          memoryRssMb: Math.round((process.memoryUsage().rss / (1024 * 1024)) * 100) / 100,
          nodeVersion: process.version,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // --- ORDERS ---
  router.get('/orders', async (req, res, next) => {
    try {
      const tenantId = req.tenantId;
      const { status, fulfillmentType, search } = req.query;
      const rawLimit = Number(req.query.limit);
      const rawOffset = Number(req.query.offset);
      const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 200) : 100;
      const offset = Number.isInteger(rawOffset) && rawOffset >= 0 ? rawOffset : 0;

      const params = [tenantId];
      const conditions = ['o.tenant_id = $1'];
      if (status && status !== 'TODOS') {
        const normalizedStatus = String(status).trim().toUpperCase();
        if (!ORDER_STATUSES.includes(normalizedStatus)) {
          const err = new Error(
            `Filtro de status inválido. Use: ${ORDER_STATUSES.join(', ')} ou TODOS.`
          );
          err.status = 400;
          err.code = 'VALIDATION_ERROR';
          throw err;
        }
        params.push(normalizedStatus);
        conditions.push(`o.status = $${params.length}`);
      }
      if (fulfillmentType && fulfillmentType !== 'TODOS') {
        const normalizedFt = String(fulfillmentType).trim().toUpperCase();
        if (!ALLOWED_FULFILLMENT_TYPES.includes(normalizedFt)) {
          const err = new Error(
            `Filtro de recebimento inválido. Use: ${ALLOWED_FULFILLMENT_TYPES.join(', ')} ou TODOS.`
          );
          err.status = 400;
          err.code = 'VALIDATION_ERROR';
          throw err;
        }
        params.push(normalizedFt);
        conditions.push(`o.fulfillment_type = $${params.length}`);
      }
      if (search && String(search).trim()) {
        params.push(`%${String(search).trim()}%`);
        conditions.push(
          `(o.order_code ILIKE $${params.length} OR o.customer_name ILIKE $${params.length} OR o.customer_phone ILIKE $${params.length})`
        );
      }
      const whereClause = `WHERE ${conditions.join(' AND ')}`;

      const limitParam = `$${params.length + 1}`;
      const offsetParam = `$${params.length + 2}`;
      const { rows: orders } = await db.query(
        `SELECT o.*, sa.estimated_minutes
         FROM orders o
         LEFT JOIN service_areas sa ON sa.id = o.service_area_id AND sa.tenant_id = o.tenant_id
         ${whereClause}
         ORDER BY o.created_at DESC
         LIMIT ${limitParam} OFFSET ${offsetParam}`,
        [...params, limit, offset]
      );

      const orderIds = orders.map((o) => o.id);
      const itemsByOrder = new Map();
      const historyByOrder = new Map();
      const latestPaymentByOrder = new Map();
      if (orderIds.length > 0) {
        const [{ rows: items }, { rows: historyRows }, { rows: payRows }] = await Promise.all([
          db.query(`SELECT * FROM order_items WHERE order_id = ANY($1::int[]) ORDER BY id`, [orderIds]),
          db.query(
            `SELECT * FROM order_status_history
             WHERE order_id = ANY($1::int[]) AND tenant_id = $2
             ORDER BY created_at ASC, id ASC`,
            [orderIds, tenantId]
          ),
          db.query(
            `SELECT DISTINCT ON (order_id)
                    id, order_id, provider, internal_reference, provider_preference_id,
                    provider_payment_id, checkout_url, sandbox_mode, status, provider_status,
                    provider_status_detail, payment_method_type, payment_method_id,
                    amount, refunded_amount, fee_amount, net_amount, currency,
                    expires_at, paid_at, provider_updated_at, created_at, updated_at
             FROM payments
             WHERE order_id = ANY($1::int[]) AND tenant_id = $2
             ORDER BY order_id, created_at DESC, id DESC`,
            [orderIds, tenantId]
          ),
        ]);
        for (const item of items) {
          if (!itemsByOrder.has(item.order_id)) {
            itemsByOrder.set(item.order_id, []);
          }
          itemsByOrder.get(item.order_id).push(item);
        }
        for (const hist of historyRows) {
          if (!historyByOrder.has(hist.order_id)) {
            historyByOrder.set(hist.order_id, []);
          }
          historyByOrder.get(hist.order_id).push(hist);
        }
        for (const pay of payRows) {
          if (!latestPaymentByOrder.has(pay.order_id)) {
            latestPaymentByOrder.set(pay.order_id, formatPaymentSummary(pay));
          }
        }
      }

      res.json({
        orders: orders.map((o) => ({
          ...o,
          fulfillment_type: o.fulfillment_type || 'DELIVERY',
          payment_status: o.payment_status || (o.status === 'CANCELADO' ? 'CANCELADO' : 'AGUARDANDO_PAGAMENTO'),
          items: itemsByOrder.get(o.id) || [],
          statusHistory: historyByOrder.get(o.id) || [],
          latestPayment: latestPaymentByOrder.get(o.id) || null,
          allowedNextStatuses: getAllowedNextStatuses(o.status, o.fulfillment_type || 'DELIVERY'),
        })),
        pagination: { limit, offset, count: orders.length },
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/orders/:id', async (req, res, next) => {
    try {
      const orderId = parsePositiveIntId(req.params.id, 'Pedido');
      const order = await getOrderDetail(db, orderId, req.tenantId);
      res.json({ order });
    } catch (err) {
      next(err);
    }
  });

  router.get('/orders/:id/history', async (req, res, next) => {
    try {
      const orderId = parsePositiveIntId(req.params.id, 'Pedido');
      const history = await getOrderStatusHistory(db, orderId, req.tenantId);
      res.json({ history });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/orders/:id/status', async (req, res, next) => {
    try {
      const tenantId = req.tenantId;
      const orderId = parsePositiveIntId(req.params.id, 'Pedido');
      const { status, reason } = req.body || {};
      const order = await updateOrderStatus(db, orderId, status, tenantId, {
        actor: getRequestActor(req),
        reason,
        source: 'OPERACAO',
      });
      const channelSync = await propagateOrderStatusToChannel(db, order, order.status, fetcher, tenantId);
      if (
        order.customer_email &&
        ['CONFIRMADO', 'SAIU_ENTREGA', 'ENTREGUE', 'CANCELADO'].includes(order.status)
      ) {
        await dispatchOrderLifecycleEmail(
          db,
          { eventType: 'ORDER_STATUS_UPDATED', order, tenantId },
          { config, fetcher }
        );
      }
      res.json({ order, channelSync });
    } catch (err) {
      next(err);
    }
  });

  router.post('/orders/:id/cancel', async (req, res, next) => {
    try {
      const tenantId = req.tenantId;
      const orderId = parsePositiveIntId(req.params.id, 'Pedido');
      const { reason } = req.body || {};
      const order = await cancelOrder(db, orderId, tenantId, {
        actor: getRequestActor(req),
        reason,
        source: 'OPERACAO',
      });
      const channelSync = order.alreadyCancelled
        ? { synced: false, skipped: 'already_cancelled' }
        : await propagateOrderStatusToChannel(db, order, 'CANCELADO', fetcher, tenantId);
      if (!order.alreadyCancelled && order.customer_email) {
        await dispatchOrderLifecycleEmail(
          db,
          { eventType: 'ORDER_STATUS_UPDATED', order, tenantId },
          { config, fetcher }
        );
      }
      res.json({ order, channelSync, alreadyCancelled: Boolean(order.alreadyCancelled) });
    } catch (err) {
      next(err);
    }
  });

  // --- PAYMENT GATEWAY (Checkout Pro / Refunds / Sync / Config) ---
  router.get('/settings/payments', async (req, res, next) => {
    try {
      const paymentConfig = await getPaymentProviderConfig(db, req.tenantId, config);
      res.json({ paymentConfig });
    } catch (err) {
      next(err);
    }
  });

  router.put('/settings/payments', async (req, res, next) => {
    try {
      const paymentConfig = await updatePaymentProviderConfig(db, req.body || {}, req.tenantId, config);
      res.json({ paymentConfig });
    } catch (err) {
      next(err);
    }
  });

  router.post('/orders/:id/payment-session', async (req, res, next) => {
    try {
      const orderId = parsePositiveIntId(req.params.id, 'Pedido');
      const idempotencyKey = req.get('idempotency-key') || req.body?.idempotencyKey || null;
      const result = await createPaymentSession(
        db,
        {
          orderId,
          provider: req.body?.provider || config.paymentProvider || 'MERCADO_PAGO',
          idempotencyKey,
        },
        req.tenantId,
        { config, fetcher, actor: getRequestActor(req) }
      );
      if (result.idempotentReplay) {
        res.setHeader('X-Idempotent-Replay', 'true');
        return res.status(200).json(result);
      }
      return res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/orders/:id/payments', async (req, res, next) => {
    try {
      const orderId = parsePositiveIntId(req.params.id, 'Pedido');
      const data = await getOrderPayments(db, orderId, req.tenantId);
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  router.get('/payments/:id', async (req, res, next) => {
    try {
      const paymentId = parsePositiveIntId(req.params.id, 'Pagamento');
      const detail = await getPaymentDetail(db, paymentId, req.tenantId);
      res.json(detail);
    } catch (err) {
      next(err);
    }
  });

  router.post('/payments/:id/sync', async (req, res, next) => {
    try {
      const paymentId = parsePositiveIntId(req.params.id, 'Pagamento');
      const result = await syncPaymentStatus(db, paymentId, req.tenantId, {
        providerPaymentId: req.body?.providerPaymentId,
        config,
        fetcher,
        actor: getRequestActor(req),
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/payments/:id/cancel', async (req, res, next) => {
    try {
      const paymentId = parsePositiveIntId(req.params.id, 'Pagamento');
      const result = await cancelGatewayPayment(db, paymentId, req.tenantId, {
        reason: req.body?.reason,
        config,
        fetcher,
        actor: getRequestActor(req),
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/payments/:id/refund', async (req, res, next) => {
    try {
      const paymentId = parsePositiveIntId(req.params.id, 'Pagamento');
      const idempotencyKey = req.get('idempotency-key') || req.body?.idempotencyKey || null;
      const result = await refundGatewayPayment(db, paymentId, req.tenantId, {
        amount: req.body?.amount,
        reason: req.body?.reason,
        idempotencyKey,
        config,
        fetcher,
        actor: getRequestActor(req),
      });
      res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      next(err);
    }
  });

  // --- STOCK / INVENTORY ---
  router.get('/stock', async (req, res, next) => {
    try {
      const includeArchived = req.query.includeArchived === 'true';
      const activeFilter = includeArchived ? '' : 'AND COALESCE(active, TRUE) = TRUE';
      const { rows } = await db.query(
        `SELECT *, (quantity <= min_quantity) AS is_low_stock
         FROM stock_items
         WHERE tenant_id = $1 ${activeFilter}
         ORDER BY is_promotion_found DESC, (quantity <= min_quantity) DESC, name ASC`,
        [req.tenantId]
      );
      res.json({ items: rows });
    } catch (err) {
      next(err);
    }
  });

  router.get('/stock/alerts', async (req, res, next) => {
    try {
      const result = await getLowStockAlerts(db, req.tenantId);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/stock/movements', async (req, res, next) => {
    try {
      const { stockItemId, movementType, origin, limit, offset } = req.query;
      const result = await listStockMovements(
        db,
        { stockItemId, movementType, origin, limit, offset },
        req.tenantId
      );
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/stock/:id/movements', async (req, res, next) => {
    try {
      const stockItemId = parsePositiveIntId(req.params.id, 'ID do insumo');
      const { movementType, origin, limit, offset } = req.query;
      const result = await listStockMovements(
        db,
        { stockItemId, movementType, origin, limit, offset },
        req.tenantId
      );
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/stock', async (req, res, next) => {
    try {
      const item = await createStockItem(db, req.body || {}, getRequestActor(req), req.tenantId);
      res.status(201).json({ item });
    } catch (err) {
      if (err.code === '23505') {
        return res.status(409).json({ error: 'Já existe um insumo com este SKU.' });
      }
      next(err);
    }
  });

  router.put('/stock/:id', async (req, res, next) => {
    try {
      const id = parsePositiveIntId(req.params.id, 'ID do insumo');
      const result = await updateStockItem(
        db,
        id,
        req.body || {},
        getRequestActor(req),
        req.tenantId
      );
      if (result.quantityChanged) {
        await recalculateStockImpact(db, [id], req.tenantId);
      }
      res.json({ item: result.item, suggestions: result.suggestions });
    } catch (err) {
      if (err.code === '23505') {
        return res.status(409).json({ error: 'Já existe um insumo com este SKU.' });
      }
      next(err);
    }
  });

  router.delete('/stock/:id', async (req, res, next) => {
    try {
      const id = parsePositiveIntId(req.params.id, 'ID do insumo');
      const result = await archiveOrDeleteStockItem(db, id, req.tenantId);
      res.json(result);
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
      const tenantId = req.tenantId;
      const id = parsePositiveIntId(req.params.id, 'ID do insumo');
      const result = await recordStockMovement(
        db,
        id,
        req.body || {},
        getRequestActor(req),
        tenantId
      );
      await recalculateStockImpact(db, [id], tenantId);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/stock/:id/quotes', async (req, res, next) => {
    try {
      const id = parsePositiveIntId(req.params.id, 'ID do insumo');
      const { rows } = await db.query(
        `SELECT * FROM stock_price_quotes
         WHERE stock_item_id = $1 AND tenant_id = $2
         ORDER BY checked_at DESC LIMIT 20`,
        [id, req.tenantId]
      );
      res.json({ quotes: rows });
    } catch (err) {
      next(err);
    }
  });

  // Ad-hoc prompt search across Mercado Livre, Shopee, and Amazon
  router.post('/stock/search-prompt', async (req, res) => {
    try {
      const {
        prompt,
        marketplaces,
        referenceCost = 0,
        unitCost = 0,
        unit,
        packageWeight,
        packageWeightUnit,
      } = req.body || {};
      const outcome = await searchMarketplacesByPrompt(
        { prompt, marketplaces, referenceCost, unitCost, unit, packageWeight, packageWeightUnit },
        fetcher
      );
      res.json(outcome);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // Trigger network price lookup for one item (supports custom prompt & marketplaces)
  router.post('/stock/:id/check-price', async (req, res, next) => {
    try {
      const id = parsePositiveIntId(req.params.id, 'ID do insumo');
      const { applyToCost = false, prompt, marketplaces } = req.body || {};
      const result = await checkAndSaveStockItemPrice(
        db,
        id,
        { applyToCost, prompt, marketplaces, tenantId: req.tenantId },
        fetcher
      );
      res.json(result);
    } catch (err) {
      if (err.status === 400) return next(err);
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
      const results = await runBatchNetworkPriceCheck(
        db,
        { applyToCost, tenantId: req.tenantId },
        fetcher
      );
      res.json({ results });
    } catch (err) {
      next(err);
    }
  });

  // Apply latest found network price as the item's unit_cost and generate menu suggestions
  router.post('/stock/:id/apply-network-price', async (req, res, next) => {
    try {
      const tenantId = req.tenantId;
      const id = parsePositiveIntId(req.params.id, 'ID do insumo');
      const { rows } = await db.query(
        `SELECT * FROM stock_items WHERE id = $1 AND tenant_id = $2`,
        [id, tenantId]
      );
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
         WHERE id = $2 AND tenant_id = $3
         RETURNING *`,
        [newCost, id, tenantId]
      );

      await db.query(
        `UPDATE stock_price_quotes
         SET applied_to_cost = TRUE
         WHERE id = (
           SELECT id FROM stock_price_quotes
           WHERE stock_item_id = $1 AND tenant_id = $2
           ORDER BY checked_at DESC
           LIMIT 1
         )`,
        [id, tenantId]
      );

      const suggestions = await generateSuggestionsForStockChange(
        db,
        id,
        previousCost,
        newCost,
        {
          isPromotion: item.is_promotion_found || newCost < previousCost,
          stockItemName: item.name,
          tenantId,
        }
      );

      res.json({ item: updated[0], suggestions });
    } catch (err) {
      next(err);
    }
  });

  // --- MENU CATEGORIES ---
  router.get('/categories', async (req, res, next) => {
    try {
      const categories = await listCategories(db, req.tenantId, { onlyActive: false });
      res.json({ categories });
    } catch (err) {
      next(err);
    }
  });

  router.post('/categories', async (req, res, next) => {
    try {
      const category = await createCategory(db, req.body || {}, req.tenantId);
      res.status(201).json({ category });
    } catch (err) {
      if (err.code === '23505') {
        return res.status(409).json({ error: 'Já existe uma categoria com este nome.' });
      }
      next(err);
    }
  });

  router.put('/categories/:id', async (req, res, next) => {
    try {
      const id = parsePositiveIntId(req.params.id, 'ID da categoria');
      const category = await updateCategory(db, id, req.body || {}, req.tenantId);
      res.json({ category });
    } catch (err) {
      if (err.code === '23505') {
        return res.status(409).json({ error: 'Já existe uma categoria com este nome.' });
      }
      next(err);
    }
  });

  router.delete('/categories/:id', async (req, res, next) => {
    try {
      const id = parsePositiveIntId(req.params.id, 'ID da categoria');
      const result = await deleteCategory(db, id, req.tenantId);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // --- MENU & RECIPES (CARDÁPIO + FICHA TÉCNICA) ---
  router.get('/menu', async (req, res, next) => {
    try {
      const tenantId = req.tenantId;
      const { rows: items } = await db.query(
        `SELECT * FROM menu_items WHERE tenant_id = $1 ORDER BY category ASC, name ASC`,
        [tenantId]
      );
      const { rows: ingredients } = await db.query(
        `SELECT mii.*, si.name AS stock_name, si.unit AS stock_unit, si.unit_cost AS stock_unit_cost
         FROM menu_item_ingredients mii
         JOIN stock_items si ON si.id = mii.stock_item_id
         WHERE si.tenant_id = $1
         ORDER BY si.name ASC`,
        [tenantId]
      );

      const optionGroupsMap = await getOptionGroupsByMenuItemIds(
        db,
        items.map((i) => i.id),
        tenantId
      );

      res.json({ items: enrichMenuItemsWithCosts(items, ingredients, optionGroupsMap) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/menu', async (req, res, next) => {
    try {
      const tenantId = req.tenantId;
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
        optionGroups,
      } = req.body || {};

      if (!name?.trim() || Number(salePrice) <= 0) {
        return res.status(400).json({ error: 'Nome e preço de venda válido são obrigatórios.' });
      }

      const cleanMargin = Math.min(Math.max(Number(targetMarginPct) || 60, 5), 90);
      const cleanInventoryMode = INVENTORY_MODES.includes(String(inventoryMode).toUpperCase())
        ? String(inventoryMode).toUpperCase()
        : 'HYBRID';

      const dedupIngredients = [];
      const seenIngIds = new Set();
      for (const ing of Array.isArray(ingredients) ? ingredients : []) {
        const stockId = Number(ing?.stockItemId);
        const qtyReq = Number(String(ing?.quantityRequired ?? 0).replace(',', '.'));
        if (!stockId || !Number.isFinite(qtyReq) || qtyReq <= 0) continue;
        if (seenIngIds.has(stockId)) continue;
        seenIngIds.add(stockId);
        dedupIngredients.push({ stockItemId: stockId, quantityRequired: qtyReq });
      }

      const stockIngIds = dedupIngredients.map((i) => i.stockItemId);
      if (stockIngIds.length > 0) {
        const { rows: ownedStock } = await db.query(
          `SELECT id FROM stock_items WHERE id = ANY($1::int[]) AND tenant_id = $2 AND COALESCE(active, TRUE) = TRUE`,
          [stockIngIds, tenantId]
        );
        if (ownedStock.length !== stockIngIds.length) {
          return res.status(400).json({ error: 'Insumo inválido, arquivado ou não pertence a este estabelecimento.' });
        }
      }

      const created = await withTransaction(db, async (client) => {
        const catRecord = await ensureCategory(client, category, tenantId);
        const { rows } = await client.query(
          `INSERT INTO menu_items (name, category, description, sale_price, target_margin_pct, prepared_quantity, inventory_mode, image_url, available, featured, tenant_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
           RETURNING *`,
          [
            name.trim(),
            catRecord?.name || String(category).trim(),
            description?.trim() || null,
            roundCurrency(salePrice),
            cleanMargin,
            Math.max(0, Math.round(Number(preparedQuantity) || 0)),
            cleanInventoryMode,
            imageUrl?.trim() || null,
            Boolean(available),
            Boolean(featured),
            tenantId,
          ]
        );
        const menuItem = rows[0];

        if (catRecord?.id) {
          await client.query(
            `UPDATE menu_items SET category_id = $1 WHERE id = $2 AND tenant_id = $3`,
            [catRecord.id, menuItem.id, tenantId]
          );
          menuItem.category_id = catRecord.id;
        }

        for (const ing of dedupIngredients) {
          await client.query(
            `INSERT INTO menu_item_ingredients (menu_item_id, stock_item_id, quantity_required)
             VALUES ($1, $2, $3)`,
            [menuItem.id, ing.stockItemId, ing.quantityRequired]
          );
        }

        if (Array.isArray(optionGroups)) {
          menuItem.optionGroups = await replaceMenuOptionGroups(
            client,
            menuItem.id,
            optionGroups,
            tenantId
          );
        } else {
          menuItem.optionGroups = [];
        }

        return menuItem;
      });

      const cost = await calculateMenuItemCost(db, created.id, tenantId);
      await enqueueAvailabilitySyncForMenuItems(db, [created.id], tenantId);
      res.status(201).json({ item: { ...created, calculatedCost: cost } });
    } catch (err) {
      next(err);
    }
  });

  router.put('/menu/:id', async (req, res, next) => {
    try {
      const tenantId = req.tenantId;
      const id = parsePositiveIntId(req.params.id, 'ID do produto');
      const { rows: existingRows } = await db.query(
        `SELECT * FROM menu_items WHERE id = $1 AND tenant_id = $2`,
        [id, tenantId]
      );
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
        optionGroups,
      } = req.body || {};

      if (!String(name || '').trim() || Number(salePrice) <= 0) {
        return res.status(400).json({ error: 'Nome e preço de venda válido são obrigatórios.' });
      }

      const cleanMargin = Math.min(Math.max(Number(targetMarginPct) || 60, 5), 90);
      const cleanInventoryMode = INVENTORY_MODES.includes(String(inventoryMode).toUpperCase())
        ? String(inventoryMode).toUpperCase()
        : 'HYBRID';

      let dedupIngredients = null;
      if (Array.isArray(ingredients)) {
        dedupIngredients = [];
        const seenIngIds = new Set();
        for (const ing of ingredients) {
          const stockId = Number(ing?.stockItemId);
          const qtyReq = Number(String(ing?.quantityRequired ?? 0).replace(',', '.'));
          if (!stockId || !Number.isFinite(qtyReq) || qtyReq <= 0) continue;
          if (seenIngIds.has(stockId)) continue;
          seenIngIds.add(stockId);
          dedupIngredients.push({ stockItemId: stockId, quantityRequired: qtyReq });
        }
        const stockIngIds = dedupIngredients.map((i) => i.stockItemId);
        if (stockIngIds.length > 0) {
          const { rows: ownedStock } = await db.query(
            `SELECT id FROM stock_items WHERE id = ANY($1::int[]) AND tenant_id = $2 AND COALESCE(active, TRUE) = TRUE`,
            [stockIngIds, tenantId]
          );
          if (ownedStock.length !== stockIngIds.length) {
            return res.status(400).json({ error: 'Insumo inválido, arquivado ou não pertence a este estabelecimento.' });
          }
        }
      }

      const updated = await withTransaction(db, async (client) => {
        const catRecord = await ensureCategory(client, category, tenantId);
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
           WHERE id = $11 AND tenant_id = $12
           RETURNING *`,
          [
            String(name).trim(),
            catRecord?.name || String(category).trim(),
            description?.trim() || null,
            roundCurrency(salePrice),
            cleanMargin,
            Math.max(0, Math.round(Number(preparedQuantity) || 0)),
            cleanInventoryMode,
            imageUrl?.trim() || null,
            Boolean(available),
            Boolean(featured),
            id,
            tenantId,
          ]
        );

        const updatedItem = rows[0];
        if (catRecord?.id) {
          await client.query(
            `UPDATE menu_items SET category_id = $1 WHERE id = $2 AND tenant_id = $3`,
            [catRecord.id, id, tenantId]
          );
          updatedItem.category_id = catRecord.id;
        }

        if (Array.isArray(dedupIngredients)) {
          await client.query(`DELETE FROM menu_item_ingredients WHERE menu_item_id = $1`, [id]);
          for (const ing of dedupIngredients) {
            await client.query(
              `INSERT INTO menu_item_ingredients (menu_item_id, stock_item_id, quantity_required)
               VALUES ($1, $2, $3)`,
              [id, ing.stockItemId, ing.quantityRequired]
            );
          }
        }

        if (Array.isArray(optionGroups)) {
          updatedItem.optionGroups = await replaceMenuOptionGroups(
            client,
            id,
            optionGroups,
            tenantId
          );
        }

        return updatedItem;
      });

      const cost = await calculateMenuItemCost(db, updated.id, tenantId);
      await enqueueAvailabilitySyncForMenuItems(db, [updated.id], tenantId);
      res.json({ item: { ...updated, calculatedCost: cost } });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/menu/:id/availability', async (req, res, next) => {
    try {
      const tenantId = req.tenantId;
      const id = parsePositiveIntId(req.params.id, 'ID do produto');
      const { available } = req.body || {};
      if (typeof available !== 'boolean') {
        return res.status(400).json({ error: 'Informe available (boolean).' });
      }

      const { rows: existingRows } = await db.query(
        `SELECT * FROM menu_items WHERE id = $1 AND tenant_id = $2`,
        [id, tenantId]
      );
      if (existingRows.length === 0) {
        return res.status(404).json({ error: 'Produto do cardápio não encontrado.' });
      }
      if (available && Number(existingRows[0].sale_price) <= 0) {
        return res.status(400).json({ error: 'Defina um preço de venda maior que zero antes de publicar o produto.' });
      }

      const { rows } = await db.query(
        `UPDATE menu_items SET available = $1, updated_at = NOW() WHERE id = $2 AND tenant_id = $3 RETURNING *`,
        [available, id, tenantId]
      );
      await enqueueAvailabilitySyncForMenuItems(db, [id], tenantId);
      res.json({ item: rows[0] });
    } catch (err) {
      next(err);
    }
  });

  router.put('/menu/:id/option-groups', async (req, res, next) => {
    try {
      const tenantId = req.tenantId;
      const id = parsePositiveIntId(req.params.id, 'ID do produto');
      const { rows: existingRows } = await db.query(
        `SELECT id FROM menu_items WHERE id = $1 AND tenant_id = $2`,
        [id, tenantId]
      );
      if (existingRows.length === 0) {
        return res.status(404).json({ error: 'Produto do cardápio não encontrado.' });
      }
      const optionGroups = await withTransaction(db, (client) =>
        replaceMenuOptionGroups(client, id, req.body?.optionGroups || [], tenantId)
      );
      res.json({ optionGroups });
    } catch (err) {
      next(err);
    }
  });

  // Quick update for ready/prepared quantity on a menu item
  router.patch('/menu/:id/prepared-quantity', async (req, res, next) => {
    try {
      const tenantId = req.tenantId;
      const id = parsePositiveIntId(req.params.id, 'ID do produto');
      const { preparedQuantity, delta } = req.body || {};

      let rows;
      if (delta !== undefined) {
        const cleanDelta = Math.round(Number(delta) || 0);
        ({ rows } = await db.query(
          `UPDATE menu_items
           SET prepared_quantity = GREATEST(0, prepared_quantity + $1), updated_at = NOW()
           WHERE id = $2 AND tenant_id = $3
           RETURNING *`,
          [cleanDelta, id, tenantId]
        ));
      } else {
        const qty = Math.max(0, Math.round(Number(preparedQuantity) || 0));
        ({ rows } = await db.query(
          `UPDATE menu_items
           SET prepared_quantity = $1, updated_at = NOW()
           WHERE id = $2 AND tenant_id = $3
           RETURNING *`,
          [qty, id, tenantId]
        ));
      }

      if (rows.length === 0) {
        return res.status(404).json({ error: 'Produto do cardápio não encontrado.' });
      }
      await enqueueAvailabilitySyncForMenuItems(db, [id], tenantId);
      res.json({ item: rows[0] });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/menu/:id', async (req, res, next) => {
    try {
      const id = parsePositiveIntId(req.params.id, 'ID do produto');
      const { rows } = await db.query(
        `DELETE FROM menu_items WHERE id = $1 AND tenant_id = $2 RETURNING id`,
        [id, req.tenantId]
      );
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
      const tenantId = req.tenantId;
      const { status = 'PENDING' } = req.query;
      const params = [tenantId];
      const conditions = ['ps.tenant_id = $1'];
      if (status !== 'ALL') {
        params.push(status);
        conditions.push(`ps.status = $${params.length}`);
      }
      const whereClause = `WHERE ${conditions.join(' AND ')}`;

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

  router.post('/suggestions/scan', async (req, res, next) => {
    try {
      const rawDiff = Number(req.body?.minDiffPct);
      const minDiffPct = Number.isFinite(rawDiff) ? Math.min(Math.max(rawDiff, 1), 50) : 3;
      const created = await generateAllMarginSuggestions(db, minDiffPct, req.tenantId);
      res.json({ createdCount: created.length, suggestions: created });
    } catch (err) {
      next(err);
    }
  });

  router.post('/suggestions/:id/apply', async (req, res, next) => {
    try {
      const tenantId = req.tenantId;
      const id = Number(req.params.id);
      const customPrice = req.body?.customPrice;

      const result = await withTransaction(db, async (client) => {
        const { rows } = await client.query(
          `SELECT * FROM price_suggestions WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
          [id, tenantId]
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
          `UPDATE menu_items SET sale_price = $1, updated_at = NOW() WHERE id = $2 AND tenant_id = $3 RETURNING *`,
          [finalPrice, suggestion.menu_item_id, tenantId]
        );

        const { rows: updatedSug } = await client.query(
          `UPDATE price_suggestions
           SET status = 'APPLIED', suggested_sale_price = $1, resolved_at = NOW()
           WHERE id = $2 AND tenant_id = $3
           RETURNING *`,
          [finalPrice, id, tenantId]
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
         WHERE id = $1 AND tenant_id = $2
         RETURNING *`,
        [id, req.tenantId]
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
  router.get('/service-areas', async (req, res, next) => {
    try {
      const { rows } = await db.query(
        `SELECT * FROM service_areas WHERE tenant_id = $1 ORDER BY active DESC, neighborhood ASC`,
        [req.tenantId]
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

      const extraWhere = onlyActive ? 'AND active = TRUE' : '';
      const { rows } = await db.query(
        `UPDATE service_areas
         SET free_shipping_min_order = $1, updated_at = NOW()
         WHERE tenant_id = $2 ${extraWhere}
         RETURNING *`,
        [parsedValue, req.tenantId]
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
        `INSERT INTO service_areas (neighborhood, city, delivery_fee, free_shipping_min_order, estimated_minutes, active, notes, tenant_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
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
          req.tenantId,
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
      const tenantId = req.tenantId;
      const id = Number(req.params.id);
      const { rows: existingRows } = await db.query(
        `SELECT * FROM service_areas WHERE id = $1 AND tenant_id = $2`,
        [id, tenantId]
      );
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
         WHERE id = $8 AND tenant_id = $9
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
          tenantId,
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
      const { rows } = await db.query(
        `DELETE FROM service_areas WHERE id = $1 AND tenant_id = $2 RETURNING id`,
        [id, req.tenantId]
      );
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
  router.get('/coupons', async (req, res, next) => {
    try {
      const { rows } = await db.query(
        `SELECT * FROM coupons WHERE tenant_id = $1 ORDER BY active DESC, created_at DESC`,
        [req.tenantId]
      );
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
          min_order_value, max_discount_value, max_uses, expires_at, active, tenant_id
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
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
          req.tenantId,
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
      const tenantId = req.tenantId;
      const id = Number(req.params.id);
      const { rows: existingRows } = await db.query(
        `SELECT * FROM coupons WHERE id = $1 AND tenant_id = $2`,
        [id, tenantId]
      );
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
         WHERE id = $10 AND tenant_id = $11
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
          tenantId,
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
      const { rows } = await db.query(
        `DELETE FROM coupons WHERE id = $1 AND tenant_id = $2 RETURNING id`,
        [id, req.tenantId]
      );
      if (rows.length === 0) {
        return res.status(404).json({ error: 'Cupom não encontrado.' });
      }
      res.json({ deleted: true });
    } catch (err) {
      next(err);
    }
  });

  // --- PIX / STORE PAYMENT SETTINGS ---
  router.get('/settings/pix', async (req, res, next) => {
    try {
      const settings = await getStorePixSettings(db, req.tenantId);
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
      const tenantId = req.tenantId;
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
          store_name, pix_enabled, pix_key_type, pix_key, pix_merchant_name, pix_merchant_city, tenant_id, updated_at
        ) VALUES (COALESCE(NULLIF($1, ''), 'Dociê Confeitaria'), $2, $3, $4, $5, $6, $7, NOW())
        ON CONFLICT (tenant_id) DO UPDATE SET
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
          tenantId,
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
  router.get('/settings/profile', async (req, res, next) => {
    try {
      const profile = await getPublicStoreProfile(db, req.tenantId);
      res.json({ profile });
    } catch (err) {
      next(err);
    }
  });

  router.put('/settings/profile', async (req, res, next) => {
    try {
      const profile = await updateStoreProfile(db, req.body || {}, req.tenantId);
      res.json({ profile });
    } catch (err) {
      next(err);
    }
  });

  // --- EXTERNAL INTEGRATIONS & NOTIFICATIONS (ViaCEP, IBGE, Resend, Image Storage) ---
  router.get('/integrations/external', async (req, res, next) => {
    try {
      const overview = await getExternalIntegrationMetrics(db, req.tenantId, { config });
      res.json(overview);
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/integrations/external/test-email',
    rateLimiters.testEmail || passthrough,
    async (req, res, next) => {
      try {
        const to = String(req.body?.to || req.user?.email || '').trim();
        if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
          return res.status(400).json({ error: 'Informe um e-mail destinatário válido para o teste.' });
        }
        let storeName = 'Dociê Confeitaria';
        const { rows } = await db.query(
          `SELECT store_name FROM store_settings WHERE tenant_id = $1 LIMIT 1`,
          [req.tenantId]
        );
        if (rows[0]?.store_name) storeName = rows[0].store_name;

        const content = buildOrderEmailContent({
          eventType: 'TEST_EMAIL',
          storeName,
          appPublicUrl: config.appPublicUrl,
        });
        const idempotencyKey =
          req.get('idempotency-key') ||
          `test-email-${req.tenantId}-${Math.floor(Date.now() / 10000)}`;
        const result = await sendTransactionalEmail(
          db,
          {
            tenantId: req.tenantId,
            to,
            subject: content.subject,
            html: content.html,
            text: content.text,
            idempotencyKey,
            templateType: 'TEST_EMAIL',
          },
          { config, fetcher }
        );
        res.json(result);
      } catch (err) {
        next(err);
      }
    }
  );

  // --- MULTICHANNEL INTEGRATIONS (iFood & Quero Delivery) ---
  router.get('/integrations', async (req, res, next) => {
    try {
      const data = await listIntegrations(db, req.tenantId);
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  router.put('/integrations/:provider', async (req, res, next) => {
    try {
      const integration = await updateIntegration(db, req.params.provider, req.body || {}, req.tenantId);
      res.json({ integration });
    } catch (err) {
      next(err);
    }
  });

  router.post('/integrations/:provider/sync', async (req, res, next) => {
    try {
      const result = await syncChannelNow(db, req.params.provider, fetcher, req.tenantId);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/integrations/:provider/simulate-order', async (req, res, next) => {
    try {
      const result = await simulateSandboxOrder(db, req.params.provider, req.body || {}, req.tenantId);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
