import { roundCurrency } from './couponService.js';
import { ORDER_STATUSES } from './orderService.js';

export const ALLOWED_PERIOD_PRESETS = Object.freeze(['today', '7d', '30d', '90d', 'all']);
export const ALLOWED_REPORT_TYPES = Object.freeze(['sales', 'products', 'stock']);

const MAX_RANGE_DAYS = 366;
const MAX_CSV_ROWS = 10000;
const DAY_MS = 24 * 60 * 60 * 1000;
const SAO_PAULO_OFFSET_MS = -3 * 60 * 60 * 1000;
const ISO_DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function createPeriodError(message) {
  const err = new Error(message);
  err.status = 400;
  err.code = 'INVALID_PERIOD';
  return err;
}

function parseDateInput(raw, { endOfDay = false } = {}) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  const trimmed = String(raw).trim();
  const match = ISO_DATE_ONLY_RE.exec(trimmed);
  if (match) {
    const year = Number(match[1]);
    const monthIndex = Number(match[2]) - 1;
    const day = Number(match[3]);
    // Alinha datas YYYY-MM-DD ao fuso operacional America/Sao_Paulo (-03:00)
    const ms = endOfDay
      ? Date.UTC(year, monthIndex, day + 1, 2, 59, 59, 999)
      : Date.UTC(year, monthIndex, day, 3, 0, 0, 0);
    const parsed = new Date(ms);
    if (
      Number.isNaN(parsed.getTime()) ||
      new Date(parsed.getTime() + SAO_PAULO_OFFSET_MS).getUTCMonth() !== monthIndex
    ) {
      throw createPeriodError('Data inválida no filtro de período.');
    }
    return parsed;
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    throw createPeriodError('Data inválida no filtro de período.');
  }
  return parsed;
}

/**
 * Resolve e valida o filtro de período (presets today, 7d, 30d, 90d, all ou intervalo from/to)
 * alinhado ao fuso operacional America/Sao_Paulo (-03:00).
 */
export function resolvePeriodRange({ preset, from, to, defaultPreset = '30d', now = new Date() } = {}) {
  const hasFrom = from !== undefined && from !== null && String(from).trim() !== '';
  const hasTo = to !== undefined && to !== null && String(to).trim() !== '';

  if (hasFrom || hasTo) {
    const fromDate = hasFrom ? parseDateInput(from, { endOfDay: false }) : null;
    const toDate = hasTo ? parseDateInput(to, { endOfDay: true }) : new Date(now.getTime());
    const effectiveFrom = fromDate || new Date(toDate.getTime() - 29 * DAY_MS);

    if (effectiveFrom.getTime() > toDate.getTime()) {
      throw createPeriodError('A data inicial (from) deve ser anterior ou igual à data final (to).');
    }
    const spanDays = (toDate.getTime() - effectiveFrom.getTime()) / DAY_MS;
    if (spanDays > MAX_RANGE_DAYS) {
      throw createPeriodError(`O intervalo máximo permitido é de ${MAX_RANGE_DAYS} dias.`);
    }

    return {
      preset: 'custom',
      fromIso: effectiveFrom.toISOString(),
      toIso: toDate.toISOString(),
      isAllTime: false,
    };
  }

  const normalizedPreset = String(preset || defaultPreset || '30d')
    .trim()
    .toLowerCase();

  if (!ALLOWED_PERIOD_PRESETS.includes(normalizedPreset)) {
    throw createPeriodError(
      `Preset de período inválido. Use: ${ALLOWED_PERIOD_PRESETS.join(', ')}.`
    );
  }

  if (normalizedPreset === 'all') {
    return {
      preset: 'all',
      fromIso: null,
      toIso: null,
      isAllTime: true,
    };
  }

  const spClock = new Date(now.getTime() + SAO_PAULO_OFFSET_MS);
  const year = spClock.getUTCFullYear();
  const monthIndex = spClock.getUTCMonth();
  const day = spClock.getUTCDate();

  const end = new Date(Date.UTC(year, monthIndex, day + 1, 2, 59, 59, 999));
  const daysBack =
    normalizedPreset === 'today' ? 0 : normalizedPreset === '7d' ? 6 : normalizedPreset === '90d' ? 89 : 29;
  const start = new Date(Date.UTC(year, monthIndex, day - daysBack, 3, 0, 0, 0));

  return {
    preset: normalizedPreset,
    fromIso: start.toISOString(),
    toIso: end.toISOString(),
    isAllTime: false,
  };
}

function buildDateFilterSql(columnSql, period, params) {
  if (!period || period.isAllTime) return '';
  params.push(period.fromIso);
  const fromIdx = params.length;
  params.push(period.toIso);
  const toIdx = params.length;
  return ` AND ${columnSql} >= $${fromIdx} AND ${columnSql} <= $${toIdx}`;
}

/**
 * Gera relatório de vendas, pedidos, ticket médio, canais, meios de pagamento e série diária.
 */
export async function getSalesReport(db, tenantId, periodInput = {}) {
  const period =
    periodInput && 'isAllTime' in periodInput
      ? periodInput
      : resolvePeriodRange({ ...periodInput, defaultPreset: '30d' });

  const baseParams = [tenantId];
  const dateClause = buildDateFilterSql('created_at', period, baseParams);

  const [summaryRes, byStatusRes, byChannelRes, byPaymentRes, dailyRes] = await Promise.all([
    db.query(
      `SELECT
         COUNT(*)::int AS total_orders_count,
         COUNT(CASE WHEN status <> 'CANCELADO' THEN 1 END)::int AS active_orders_count,
         COUNT(CASE WHEN status = 'PENDENTE' THEN 1 END)::int AS pending_orders_count,
         COUNT(CASE WHEN status = 'ENTREGUE' THEN 1 END)::int AS completed_orders_count,
         COUNT(CASE WHEN status = 'CANCELADO' THEN 1 END)::int AS cancelled_orders_count,
         COALESCE(SUM(CASE WHEN status <> 'CANCELADO' THEN total ELSE 0 END), 0) AS total_revenue,
         COALESCE(SUM(CASE WHEN status <> 'CANCELADO' AND payment_status = 'APROVADO' THEN total ELSE 0 END), 0) AS paid_revenue,
         COALESCE(SUM(CASE WHEN status <> 'CANCELADO' THEN discount_amount ELSE 0 END), 0) AS total_discounts,
         COALESCE(SUM(CASE WHEN status <> 'CANCELADO' THEN delivery_fee ELSE 0 END), 0) AS total_delivery_fees
       FROM orders
       WHERE tenant_id = $1${dateClause}`,
      baseParams
    ),
    db.query(
      `SELECT status, COUNT(*)::int AS count, COALESCE(SUM(total), 0) AS revenue
       FROM orders
       WHERE tenant_id = $1${dateClause}
       GROUP BY status`,
      baseParams
    ),
    db.query(
      `SELECT
         COALESCE(source_channel, 'DOCIE') AS channel,
         COUNT(CASE WHEN status <> 'CANCELADO' THEN 1 END)::int AS orders_count,
         COALESCE(SUM(CASE WHEN status <> 'CANCELADO' THEN total ELSE 0 END), 0) AS revenue
       FROM orders
       WHERE tenant_id = $1${dateClause}
       GROUP BY COALESCE(source_channel, 'DOCIE')
       ORDER BY revenue DESC`,
      baseParams
    ),
    db.query(
      `SELECT
         COALESCE(payment_method, 'PIX') AS payment_method,
         COUNT(CASE WHEN status <> 'CANCELADO' THEN 1 END)::int AS orders_count,
         COALESCE(SUM(CASE WHEN status <> 'CANCELADO' THEN total ELSE 0 END), 0) AS revenue,
         COUNT(CASE WHEN status <> 'CANCELADO' AND payment_status = 'APROVADO' THEN 1 END)::int AS paid_orders_count
       FROM orders
       WHERE tenant_id = $1${dateClause}
       GROUP BY COALESCE(payment_method, 'PIX')
       ORDER BY revenue DESC`,
      baseParams
    ),
    db.query(
      `SELECT
         TO_CHAR((created_at AT TIME ZONE 'America/Sao_Paulo')::date, 'YYYY-MM-DD') AS day,
         COUNT(CASE WHEN status <> 'CANCELADO' THEN 1 END)::int AS orders_count,
         COUNT(CASE WHEN status = 'CANCELADO' THEN 1 END)::int AS cancelled_count,
         COALESCE(SUM(CASE WHEN status <> 'CANCELADO' THEN total ELSE 0 END), 0) AS revenue
       FROM orders
       WHERE tenant_id = $1${dateClause}
       GROUP BY 1
       ORDER BY 1 ASC`,
      baseParams
    ),
  ]);

  const raw = summaryRes.rows[0] || {};
  const totalOrdersCount = Number(raw.total_orders_count || 0);
  const activeOrdersCount = Number(raw.active_orders_count || 0);
  const cancelledOrdersCount = Number(raw.cancelled_orders_count || 0);
  const totalRevenue = roundCurrency(raw.total_revenue || 0);
  const averageTicket = activeOrdersCount > 0 ? roundCurrency(totalRevenue / activeOrdersCount) : 0;
  const cancellationRate =
    totalOrdersCount > 0
      ? Math.round((cancelledOrdersCount / totalOrdersCount) * 10000) / 100
      : 0;

  const statusOrderMap = new Map(ORDER_STATUSES.map((s, idx) => [s, idx]));
  const byStatus = byStatusRes.rows
    .map((row) => ({
      status: row.status,
      count: Number(row.count || 0),
      revenue: roundCurrency(row.revenue || 0),
    }))
    .sort((a, b) => (statusOrderMap.get(a.status) ?? 99) - (statusOrderMap.get(b.status) ?? 99));

  return {
    period,
    summary: {
      totalOrdersCount,
      activeOrdersCount,
      pendingOrdersCount: Number(raw.pending_orders_count || 0),
      completedOrdersCount: Number(raw.completed_orders_count || 0),
      cancelledOrdersCount,
      cancellationRate,
      totalRevenue,
      paidRevenue: roundCurrency(raw.paid_revenue || 0),
      averageTicket,
      totalDiscounts: roundCurrency(raw.total_discounts || 0),
      totalDeliveryFees: roundCurrency(raw.total_delivery_fees || 0),
    },
    byStatus,
    byChannel: byChannelRes.rows.map((row) => ({
      channel: row.channel,
      ordersCount: Number(row.orders_count || 0),
      revenue: roundCurrency(row.revenue || 0),
    })),
    byPaymentMethod: byPaymentRes.rows.map((row) => ({
      paymentMethod: row.payment_method,
      ordersCount: Number(row.orders_count || 0),
      paidOrdersCount: Number(row.paid_orders_count || 0),
      revenue: roundCurrency(row.revenue || 0),
    })),
    dailySeries: dailyRes.rows.map((row) => ({
      day: row.day,
      ordersCount: Number(row.orders_count || 0),
      cancelledCount: Number(row.cancelled_count || 0),
      revenue: roundCurrency(row.revenue || 0),
      averageTicket:
        Number(row.orders_count || 0) > 0
          ? roundCurrency(Number(row.revenue || 0) / Number(row.orders_count))
          : 0,
    })),
  };
}

/**
 * Gera relatório de desempenho de produtos (quantidade vendida, receita, custo estimado e margem).
 */
export async function getProductsReport(db, tenantId, periodInput = {}) {
  const period =
    periodInput && 'isAllTime' in periodInput
      ? periodInput
      : resolvePeriodRange({ ...periodInput, defaultPreset: '30d' });

  const params = [tenantId];
  const dateClause = buildDateFilterSql('o.created_at', period, params);

  const [salesRes, recipeCostRes, catalogRes] = await Promise.all([
    db.query(
      `SELECT
         oi.menu_item_id,
         COALESCE(MAX(mi.name), MAX(oi.item_name_snapshot)) AS name,
         COALESCE(MAX(mi.category), 'Outros') AS category,
         MAX(mi.sale_price) AS current_sale_price,
         MAX(mi.prepared_quantity) AS prepared_quantity,
         MAX(mi.inventory_mode) AS inventory_mode,
         BOOL_OR(COALESCE(mi.available, FALSE)) AS available,
         COUNT(DISTINCT o.id)::int AS orders_count,
         COALESCE(SUM(oi.quantity), 0)::int AS quantity_sold,
         COALESCE(SUM(oi.line_total), 0) AS gross_revenue
       FROM order_items oi
       INNER JOIN orders o ON o.id = oi.order_id AND o.tenant_id = $1
       LEFT JOIN menu_items mi ON mi.id = oi.menu_item_id AND mi.tenant_id = $1
       WHERE o.status <> 'CANCELADO'${dateClause}
       GROUP BY oi.menu_item_id, oi.item_name_snapshot
       ORDER BY quantity_sold DESC, gross_revenue DESC`,
      params
    ),
    db.query(
      `SELECT
         mii.menu_item_id,
         COALESCE(SUM(mii.quantity_required * si.unit_cost), 0) AS unit_cost
       FROM menu_item_ingredients mii
       INNER JOIN menu_items mi ON mi.id = mii.menu_item_id AND mi.tenant_id = $1
       INNER JOIN stock_items si ON si.id = mii.stock_item_id AND si.tenant_id = $1
       GROUP BY mii.menu_item_id`,
      [tenantId]
    ),
    db.query(
      `SELECT COUNT(*)::int AS total_menu_items,
              COUNT(CASE WHEN available = TRUE THEN 1 END)::int AS available_menu_items
       FROM menu_items
       WHERE tenant_id = $1`,
      [tenantId]
    ),
  ]);

  const costMap = new Map(
    recipeCostRes.rows.map((r) => [Number(r.menu_item_id), roundCurrency(r.unit_cost || 0)])
  );

  const items = salesRes.rows.map((row) => {
    const quantitySold = Number(row.quantity_sold || 0);
    const grossRevenue = roundCurrency(row.gross_revenue || 0);
    const estimatedUnitCost = row.menu_item_id ? costMap.get(Number(row.menu_item_id)) ?? 0 : 0;
    const totalEstimatedCost = roundCurrency(estimatedUnitCost * quantitySold);
    const estimatedMarginAmount = roundCurrency(grossRevenue - totalEstimatedCost);
    const estimatedMarginPercent =
      grossRevenue > 0
        ? Math.round((estimatedMarginAmount / grossRevenue) * 10000) / 100
        : 0;

    return {
      menuItemId: row.menu_item_id ? Number(row.menu_item_id) : null,
      name: row.name,
      category: row.category || 'Outros',
      currentSalePrice: row.current_sale_price !== null ? roundCurrency(row.current_sale_price) : null,
      preparedQuantity: row.prepared_quantity !== null ? Number(row.prepared_quantity) : null,
      inventoryMode: row.inventory_mode || 'HYBRID',
      available: Boolean(row.available),
      ordersCount: Number(row.orders_count || 0),
      quantitySold,
      grossRevenue,
      averageUnitPrice: quantitySold > 0 ? roundCurrency(grossRevenue / quantitySold) : 0,
      estimatedUnitCost,
      totalEstimatedCost,
      estimatedMarginPercent,
    };
  });

  const totalUnitsSold = items.reduce((acc, item) => acc + item.quantitySold, 0);
  const totalRevenue = roundCurrency(items.reduce((acc, item) => acc + item.grossRevenue, 0));

  return {
    period,
    summary: {
      distinctProductsSold: items.length,
      totalUnitsSold,
      totalRevenue,
      totalMenuItems: Number(catalogRes.rows[0]?.total_menu_items || 0),
      availableMenuItems: Number(catalogRes.rows[0]?.available_menu_items || 0),
    },
    items,
  };
}

/**
 * Gera relatório de posição atual de estoque e movimentações no período.
 */
export async function getStockReport(db, tenantId, periodInput = {}) {
  const period =
    periodInput && 'isAllTime' in periodInput
      ? periodInput
      : resolvePeriodRange({ ...periodInput, defaultPreset: '30d' });

  const movParams = [tenantId];
  const movDateClause = buildDateFilterSql('sm.created_at', period, movParams);

  const [itemsRes, movSummaryRes, recentMovRes] = await Promise.all([
    db.query(
      `SELECT
         id,
         name,
         sku,
         category,
         unit,
         package_weight,
         package_weight_unit,
         quantity,
         min_quantity,
         unit_cost,
         allow_negative_stock,
         is_promotion_found,
         last_network_price
       FROM stock_items
       WHERE tenant_id = $1 AND COALESCE(active, TRUE) = TRUE
       ORDER BY (quantity <= min_quantity) DESC, name ASC`,
      [tenantId]
    ),
    db.query(
      `SELECT
         sm.movement_type,
         COUNT(*)::int AS count,
         COALESCE(SUM(sm.quantity_delta), 0) AS total_delta
       FROM stock_movements sm
       WHERE sm.tenant_id = $1${movDateClause}
       GROUP BY sm.movement_type
       ORDER BY count DESC`,
      movParams
    ),
    db.query(
      `SELECT
         sm.id,
         sm.stock_item_id,
         si.name AS stock_item_name,
         si.unit,
         sm.movement_type,
         sm.quantity_delta,
         sm.balance_before,
         sm.balance_after,
         sm.origin,
         sm.reason,
         sm.order_id,
         sm.created_at
       FROM stock_movements sm
       INNER JOIN stock_items si ON si.id = sm.stock_item_id AND si.tenant_id = $1
       WHERE sm.tenant_id = $1${movDateClause}
       ORDER BY sm.created_at DESC, sm.id DESC
       LIMIT 50`,
      movParams
    ),
  ]);

  let lowStockCount = 0;
  let outOfStockCount = 0;
  let totalEstimatedValue = 0;

  const items = itemsRes.rows.map((row) => {
    const qty = Number(row.quantity || 0);
    const minQty = Number(row.min_quantity || 0);
    const unitCost = roundCurrency(row.unit_cost || 0);
    const estimatedValue = roundCurrency(Math.max(0, qty) * unitCost);
    const isLowStock = qty <= minQty;
    const isOutOfStock = qty <= 0;

    if (isLowStock) lowStockCount += 1;
    if (isOutOfStock) outOfStockCount += 1;
    totalEstimatedValue = roundCurrency(totalEstimatedValue + estimatedValue);

    return {
      id: Number(row.id),
      name: row.name,
      sku: row.sku || null,
      category: row.category || 'Ingredientes',
      unit: row.unit || 'un',
      packageWeight: row.package_weight !== null && row.package_weight !== undefined ? Number(row.package_weight) : null,
      packageWeightUnit: row.package_weight_unit || null,
      quantity: qty,
      minQuantity: minQty,
      unitCost,
      estimatedValue,
      isLowStock,
      isOutOfStock,
      allowNegativeStock: Boolean(row.allow_negative_stock),
      isPromotionFound: Boolean(row.is_promotion_found),
      lastNetworkPrice: row.last_network_price !== null ? roundCurrency(row.last_network_price) : null,
    };
  });

  const movementsSummary = movSummaryRes.rows.map((row) => ({
    movementType: row.movement_type,
    count: Number(row.count || 0),
    totalDelta: Number(row.total_delta || 0),
  }));
  const movementsCount = movementsSummary.reduce((acc, m) => acc + m.count, 0);

  return {
    period,
    summary: {
      totalItems: items.length,
      lowStockCount,
      outOfStockCount,
      totalEstimatedValue,
      movementsCount,
    },
    items,
    movementsSummary,
    recentMovements: recentMovRes.rows.map((row) => ({
      id: Number(row.id),
      stockItemId: Number(row.stock_item_id),
      stockItemName: row.stock_item_name,
      unit: row.unit,
      movementType: row.movement_type,
      quantityDelta: Number(row.quantity_delta || 0),
      balanceBefore: row.balance_before !== null ? Number(row.balance_before) : null,
      balanceAfter: row.balance_after !== null ? Number(row.balance_after) : null,
      origin: row.origin || 'MANUAL',
      reason: row.reason || '',
      orderId: row.order_id ? Number(row.order_id) : null,
      createdAt: row.created_at,
    })),
  };
}

/**
 * Escapa célula CSV conforme RFC-4180 e neutraliza formula injection (=, +, -, @, TAB, CR).
 */
export function escapeCsvCell(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }
  if (typeof value === 'boolean') {
    return value ? 'TRUE' : 'FALSE';
  }
  let text = String(value);
  const trimmedStart = text.trimStart();
  const firstChar = trimmedStart.charAt(0);
  const isPlainSignedNumber = /^[+-]\d+(\.\d+)?$/.test(trimmedStart.trim());
  if (
    !isPlainSignedNumber &&
    (firstChar === '=' ||
      firstChar === '+' ||
      firstChar === '-' ||
      firstChar === '@' ||
      text.charAt(0) === '\t' ||
      text.charAt(0) === '\r')
  ) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function buildCsv(headers, rows) {
  const headerLine = headers.map((h) => escapeCsvCell(h)).join(',');
  const bodyLines = rows.map((row) => row.map((cell) => escapeCsvCell(cell)).join(','));
  return `\uFEFF${[headerLine, ...bodyLines].join('\r\n')}\r\n`;
}

/**
 * Gera CSV seguro (sem PII do cliente) para vendas, produtos ou estoque.
 */
export async function exportReportCsv(db, tenantId, { type = 'sales', preset, from, to } = {}) {
  const normalizedType = String(type || 'sales').trim().toLowerCase();
  if (!ALLOWED_REPORT_TYPES.includes(normalizedType)) {
    const err = new Error(`Tipo de relatório inválido. Use: ${ALLOWED_REPORT_TYPES.join(', ')}.`);
    err.status = 400;
    err.code = 'INVALID_REPORT_TYPE';
    throw err;
  }

  const period = resolvePeriodRange({ preset, from, to, defaultPreset: '30d' });
  const dateStamp = new Date().toISOString().slice(0, 10);

  if (normalizedType === 'sales') {
    const params = [tenantId];
    const dateClause = buildDateFilterSql('created_at', period, params);
    params.push(MAX_CSV_ROWS);
    const limitIdx = params.length;
    const { rows } = await db.query(
      `SELECT
         order_code,
         created_at,
         status,
         payment_status,
         payment_method,
         COALESCE(source_channel, 'DOCIE') AS source_channel,
         fulfillment_type,
         subtotal,
         delivery_fee,
         discount_amount,
         total
       FROM orders
       WHERE tenant_id = $1${dateClause}
       ORDER BY created_at DESC, id DESC
       LIMIT $${limitIdx}`,
      params
    );

    const headers = [
      'order_code',
      'created_at',
      'status',
      'payment_status',
      'payment_method',
      'source_channel',
      'fulfillment_type',
      'subtotal',
      'delivery_fee',
      'discount_amount',
      'total',
    ];
    const csvRows = rows.map((r) => [
      r.order_code,
      r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at || ''),
      r.status,
      r.payment_status,
      r.payment_method,
      r.source_channel,
      r.fulfillment_type,
      roundCurrency(r.subtotal || 0).toFixed(2),
      roundCurrency(r.delivery_fee || 0).toFixed(2),
      roundCurrency(r.discount_amount || 0).toFixed(2),
      roundCurrency(r.total || 0).toFixed(2),
    ]);

    return {
      filename: `relatorio-vendas-${dateStamp}.csv`,
      contentType: 'text/csv; charset=utf-8',
      csv: buildCsv(headers, csvRows),
    };
  }

  if (normalizedType === 'products') {
    const report = await getProductsReport(db, tenantId, period);
    const headers = [
      'menu_item_id',
      'name',
      'category',
      'orders_count',
      'quantity_sold',
      'average_unit_price',
      'gross_revenue',
      'estimated_unit_cost',
      'estimated_margin_pct',
      'available',
    ];
    const csvRows = report.items.map((item) => [
      item.menuItemId ?? '',
      item.name,
      item.category,
      item.ordersCount,
      item.quantitySold,
      item.averageUnitPrice.toFixed(2),
      item.grossRevenue.toFixed(2),
      item.estimatedUnitCost.toFixed(2),
      item.estimatedMarginPercent.toFixed(2),
      item.available ? 'SIM' : 'NAO',
    ]);

    return {
      filename: `relatorio-produtos-${dateStamp}.csv`,
      contentType: 'text/csv; charset=utf-8',
      csv: buildCsv(headers, csvRows),
      summary: report.summary,
    };
  }

  const report = await getStockReport(db, tenantId, period);
  const headers = [
    'stock_item_id',
    'sku',
    'name',
    'category',
    'unit',
    'package_weight',
    'package_weight_unit',
    'quantity',
    'min_quantity',
    'status',
    'unit_cost',
    'estimated_value',
  ];
  const csvRows = report.items.map((item) => [
    item.id,
    item.sku || '',
    item.name,
    item.category,
    item.unit,
    item.packageWeight ?? '',
    item.packageWeightUnit || '',
    item.quantity,
    item.minQuantity,
    item.isOutOfStock ? 'ESGOTADO' : item.isLowStock ? 'BAIXO' : 'OK',
    item.unitCost.toFixed(2),
    item.estimatedValue.toFixed(2),
  ]);

  return {
    filename: `relatorio-estoque-${dateStamp}.csv`,
    contentType: 'text/csv; charset=utf-8',
    csv: buildCsv(headers, csvRows),
    summary: report.summary,
  };
}

function sanitizeAlertMessage(msg) {
  if (!msg) return '';
  return String(msg)
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/sk_[a-zA-Z0-9_-]+/g, '[REDACTED]')
    .slice(0, 240);
}

/**
 * Conta o total real de alertas de webhooks e integrações do tenant sem carregar payloads completos.
 */
export async function countWebhookFailureAlerts(db, tenantId, { hours = 24 } = {}) {
  const safeHours = Math.min(Math.max(Number.parseInt(hours, 10) || 24, 1), 168);
  const [payRes, chRes, extRes] = await Promise.all([
    db.query(
      `SELECT COUNT(*)::int AS total
       FROM payment_webhook_events
       WHERE tenant_id = $1
         AND processing_status IN ('FAILED', 'REJECTED')
         AND created_at >= NOW() - ($2::int * INTERVAL '1 hour')`,
      [tenantId, safeHours]
    ),
    db.query(
      `SELECT COUNT(*)::int AS total
       FROM channel_integrations
       WHERE tenant_id = $1
         AND last_error IS NOT NULL
         AND TRIM(last_error) <> ''`,
      [tenantId]
    ),
    db.query(
      `SELECT COUNT(*)::int AS total
       FROM external_integration_logs
       WHERE tenant_id = $1
         AND status IN ('FAILED', 'CIRCUIT_OPEN', 'QUOTA_BLOCKED')
         AND created_at >= NOW() - ($2::int * INTERVAL '1 hour')`,
      [tenantId, safeHours]
    ),
  ]);

  return (
    Number(payRes.rows[0]?.total || 0) +
    Number(chRes.rows[0]?.total || 0) +
    Number(extRes.rows[0]?.total || 0)
  );
}

/**
 * Consolida alertas de webhooks com falha/rejeição, erros em canais e falhas externas do tenant.
 */
export async function getWebhookFailureAlerts(db, tenantId, { hours = 24, limit = 50 } = {}) {
  const safeHours = Math.min(Math.max(Number.parseInt(hours, 10) || 24, 1), 168);
  const safeLimit = Math.min(Math.max(Number.parseInt(limit, 10) || 50, 1), 100);

  const [paymentRes, channelRes, extRes] = await Promise.all([
    db.query(
      `SELECT
         id,
         provider,
         topic,
         action,
         external_resource_id,
         request_id,
         signature_valid,
         processing_status,
         error_message,
         created_at
       FROM payment_webhook_events
       WHERE tenant_id = $1
         AND processing_status IN ('FAILED', 'REJECTED')
         AND created_at >= NOW() - ($2::int * INTERVAL '1 hour')
       ORDER BY created_at DESC, id DESC
       LIMIT $3`,
      [tenantId, safeHours, safeLimit]
    ),
    db.query(
      `SELECT
         id,
         provider,
         display_name,
         enabled,
         last_error,
         updated_at
       FROM channel_integrations
       WHERE tenant_id = $1
         AND last_error IS NOT NULL
         AND TRIM(last_error) <> ''
       ORDER BY updated_at DESC`,
      [tenantId]
    ),
    db.query(
      `SELECT
         id,
         provider,
         operation,
         status,
         http_status,
         error_code,
         created_at
       FROM external_integration_logs
       WHERE tenant_id = $1
         AND status IN ('FAILED', 'CIRCUIT_OPEN', 'QUOTA_BLOCKED')
         AND created_at >= NOW() - ($2::int * INTERVAL '1 hour')
       ORDER BY created_at DESC, id DESC
       LIMIT $3`,
      [tenantId, safeHours, safeLimit]
    ),
  ]);

  const paymentWebhookFailures = paymentRes.rows.map((r) => ({
    id: Number(r.id),
    source: 'PAYMENT_WEBHOOK',
    severity: r.processing_status === 'FAILED' ? 'CRITICAL' : 'WARNING',
    provider: r.provider,
    topic: r.topic || null,
    action: r.action || null,
    externalResourceId: r.external_resource_id || null,
    requestId: r.request_id || null,
    signatureValid: Boolean(r.signature_valid),
    status: r.processing_status,
    message: sanitizeAlertMessage(r.error_message || 'Falha no processamento do webhook'),
    createdAt: r.created_at,
  }));

  const channelErrors = channelRes.rows.map((r) => ({
    id: Number(r.id),
    source: 'CHANNEL_INTEGRATION',
    severity: r.enabled ? 'CRITICAL' : 'WARNING',
    provider: r.provider,
    displayName: r.display_name,
    enabled: Boolean(r.enabled),
    message: sanitizeAlertMessage(r.last_error),
    createdAt: r.updated_at,
  }));

  const externalIntegrationFailures = extRes.rows.map((r) => ({
    id: Number(r.id),
    source: 'EXTERNAL_INTEGRATION',
    severity: r.status === 'CIRCUIT_OPEN' ? 'CRITICAL' : 'WARNING',
    provider: r.provider,
    operation: r.operation,
    status: r.status,
    httpStatus: r.http_status ? Number(r.http_status) : null,
    errorCode: r.error_code || null,
    createdAt: r.created_at,
  }));

  const allAlerts = [
    ...paymentWebhookFailures,
    ...channelErrors,
    ...externalIntegrationFailures,
  ];
  const criticalCount = allAlerts.filter((a) => a.severity === 'CRITICAL').length;
  const warningCount = allAlerts.length - criticalCount;

  return {
    windowHours: safeHours,
    totalAlerts: allAlerts.length,
    criticalCount,
    warningCount,
    paymentWebhookFailures,
    channelErrors,
    externalIntegrationFailures,
  };
}
