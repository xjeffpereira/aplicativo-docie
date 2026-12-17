import crypto from 'node:crypto';
import { withTransaction } from '../../db/pool.js';
import { addMoney, roundMoney, subMoney } from '../../utils/decimal.js';
import {
  adjustStockForOrder,
  normalizeIdempotencyKey,
} from '../orderService.js';
import {
  enqueueAvailabilitySyncForMenuItems,
  recalculateStockImpact,
} from '../channels/sharedInventoryService.js';
import {
  canAdvancePaymentStatus,
  getPaymentProviderAdapter,
  normalizePaymentProvider,
  sanitizeErrorMessage,
  sanitizeGatewayObject,
} from './paymentProvider.js';
import { dispatchOrderLifecycleEmail } from '../integrations/emailProvider.js';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForDraftCheckout(db, paymentId, tenantId, maxWaitMs = 4500) {
  const deadline = Date.now() + maxWaitMs;
  let lastRow = null;
  while (Date.now() < deadline) {
    const { rows } = await db.query(
      `SELECT * FROM payments WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
      [paymentId, tenantId]
    );
    lastRow = rows[0] || null;
    if (!lastRow) {
      return { status: 'MISSING', payment: null };
    }
    if (lastRow.status !== 'AGUARDANDO_PAGAMENTO') {
      return { status: lastRow.status, payment: lastRow };
    }
    if (lastRow.checkout_url) {
      return { status: 'READY', payment: lastRow };
    }
    await sleep(80);
  }
  return { status: 'TIMEOUT', payment: lastRow };
}

async function waitForPendingRefund(db, refundId, tenantId, maxWaitMs = 4500) {
  const deadline = Date.now() + maxWaitMs;
  let lastRow = null;
  while (Date.now() < deadline) {
    const { rows } = await db.query(
      `SELECT * FROM payment_refunds WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
      [refundId, tenantId]
    );
    lastRow = rows[0] || null;
    if (!lastRow) {
      return { status: 'MISSING', refund: null };
    }
    if (lastRow.status !== 'PENDING') {
      return { status: lastRow.status, refund: lastRow };
    }
    await sleep(80);
  }
  return { status: 'TIMEOUT', refund: lastRow };
}

export const DEFAULT_PAYMENT_FEE_CONFIG = Object.freeze({
  pixPct: 0.99,
  creditCardPct: 4.98,
  debitCardPct: 1.99,
  fixedFee: 0,
  settlementDaysPix: 0,
  settlementDaysCard: 14,
  notes: 'Tarifas configuráveis por conta do vendedor (não fixas em código).',
});

function generateInternalPaymentRef() {
  return `payref_${crypto.randomBytes(12).toString('hex')}`;
}

function clampNumber(val, min, max, fallback) {
  if (val === undefined || val === null || val === '') return fallback;
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

function normalizeFeeConfig(raw = {}, existing = DEFAULT_PAYMENT_FEE_CONFIG) {
  const base = { ...DEFAULT_PAYMENT_FEE_CONFIG, ...(existing || {}) };
  if (!raw || typeof raw !== 'object') return base;
  return {
    pixPct: clampNumber(raw.pixPct, 0, 100, base.pixPct),
    creditCardPct: clampNumber(raw.creditCardPct, 0, 100, base.creditCardPct),
    debitCardPct: clampNumber(raw.debitCardPct, 0, 100, base.debitCardPct),
    fixedFee: clampNumber(raw.fixedFee, 0, 1000, base.fixedFee),
    settlementDaysPix: Math.round(clampNumber(raw.settlementDaysPix, 0, 365, base.settlementDaysPix)),
    settlementDaysCard: Math.round(clampNumber(raw.settlementDaysCard, 0, 365, base.settlementDaysCard)),
    notes:
      raw.notes !== undefined
        ? String(raw.notes || '').trim().slice(0, 240)
        : base.notes,
  };
}

export function formatPaymentSummary(row, { includeCheckoutUrl = true } = {}) {
  if (!row) return null;
  const isExpired =
    row.status === 'AGUARDANDO_PAGAMENTO' &&
    row.expires_at &&
    new Date(row.expires_at).getTime() <= Date.now();
  return {
    id: row.id,
    orderId: row.order_id,
    provider: row.provider,
    internalReference: row.internal_reference,
    providerPreferenceId: row.provider_preference_id || null,
    providerPaymentId: row.provider_payment_id || null,
    checkoutUrl:
      includeCheckoutUrl && row.status === 'AGUARDANDO_PAGAMENTO' && !isExpired
        ? row.checkout_url || null
        : null,
    sandboxMode: Boolean(row.sandbox_mode),
    status: row.status,
    providerStatus: row.provider_status || null,
    providerStatusDetail: row.provider_status_detail || null,
    paymentMethodType: row.payment_method_type || null,
    paymentMethodId: row.payment_method_id || null,
    amount: roundMoney(row.amount),
    refundedAmount: roundMoney(row.refunded_amount || 0),
    feeAmount: row.fee_amount !== null && row.fee_amount !== undefined ? roundMoney(row.fee_amount) : null,
    netAmount: row.net_amount !== null && row.net_amount !== undefined ? roundMoney(row.net_amount) : null,
    currency: row.currency || 'BRL',
    expiresAt: row.expires_at || null,
    paidAt: row.paid_at || null,
    providerUpdatedAt: row.provider_updated_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function formatPublicPaymentSummary(row) {
  if (!row) return null;
  const full = formatPaymentSummary(row, { includeCheckoutUrl: true });
  return {
    id: full.id,
    provider: full.provider,
    status: full.status,
    sandboxMode: full.sandboxMode,
    checkoutUrl: full.checkoutUrl,
    amount: full.amount,
    currency: full.currency,
    expiresAt: full.expiresAt,
    paidAt: full.paidAt,
    createdAt: full.createdAt,
  };
}

function formatProviderConfig(row, config = {}) {
  const defaultSandbox =
    config.mpSandboxMode !== undefined ? Boolean(config.mpSandboxMode) : !config.isProduction;
  return {
    provider: row?.provider || 'MERCADO_PAGO',
    enabled: row ? Boolean(row.enabled) : false,
    sandboxMode: row ? Boolean(row.sandbox_mode) : defaultSandbox,
    pixEnabled: row ? Boolean(row.pix_enabled) : true,
    cardEnabled: row ? Boolean(row.card_enabled) : true,
    checkoutExpirationMinutes: row ? Number(row.checkout_expiration_minutes || 30) : 30,
    feeConfig: normalizeFeeConfig(row?.fee_config_json),
    credentialsConfigured: Boolean(String(config.mpAccessToken || '').trim()),
    webhookSecretConfigured: Boolean(String(config.mpWebhookSecret || '').trim()),
    updatedAt: row?.updated_at || null,
  };
}

export async function getPaymentProviderConfig(db, tenantId = 1, config = {}, providerName = 'MERCADO_PAGO') {
  const provider = normalizePaymentProvider(providerName);
  const { rows } = await db.query(
    `SELECT * FROM payment_provider_configs WHERE tenant_id = $1 AND provider = $2 LIMIT 1`,
    [tenantId, provider]
  );
  return formatProviderConfig(rows[0] || null, config);
}

export async function getPublicPaymentConfig(db, tenantId = 1, config = {}) {
  const full = await getPaymentProviderConfig(db, tenantId, config);
  return {
    provider: full.provider,
    enabled: full.enabled && full.credentialsConfigured,
    configured: full.credentialsConfigured,
    sandboxMode: full.sandboxMode,
    pixEnabled: full.pixEnabled,
    cardEnabled: full.cardEnabled,
    checkoutExpirationMinutes: full.checkoutExpirationMinutes,
  };
}

export async function updatePaymentProviderConfig(db, payload = {}, tenantId = 1, config = {}) {
  const provider = normalizePaymentProvider(payload.provider || 'MERCADO_PAGO');
  const current = await getPaymentProviderConfig(db, tenantId, config, provider);
  const nextSandbox =
    payload.sandboxMode !== undefined ? Boolean(payload.sandboxMode) : current.sandboxMode;

  if (!nextSandbox && !config.isProduction) {
    const err = new Error(
      'Credenciais de produção do gateway não podem ser ativadas fora de NODE_ENV=production.'
    );
    err.status = 400;
    err.code = 'GATEWAY_PROD_FORBIDDEN_IN_DEV';
    throw err;
  }

  const nextEnabled =
    payload.enabled !== undefined ? Boolean(payload.enabled) : current.enabled;
  const nextPixEnabled =
    payload.pixEnabled !== undefined ? Boolean(payload.pixEnabled) : current.pixEnabled;
  const nextCardEnabled =
    payload.cardEnabled !== undefined ? Boolean(payload.cardEnabled) : current.cardEnabled;

  if (nextEnabled && !nextPixEnabled && !nextCardEnabled) {
    const err = new Error('Habilite pelo menos um meio de pagamento (PIX ou Cartão).');
    err.status = 400;
    err.code = 'VALIDATION_ERROR';
    throw err;
  }

  const expMinutes = Math.round(
    clampNumber(payload.checkoutExpirationMinutes, 5, 1440, current.checkoutExpirationMinutes)
  );
  const nextFees = normalizeFeeConfig(payload.feeConfig, current.feeConfig);

  const { rows } = await db.query(
    `INSERT INTO payment_provider_configs (
      tenant_id, provider, enabled, sandbox_mode, pix_enabled, card_enabled,
      checkout_expiration_minutes, fee_config_json, updated_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, NOW())
    ON CONFLICT (tenant_id, provider) DO UPDATE SET
      enabled = EXCLUDED.enabled,
      sandbox_mode = EXCLUDED.sandbox_mode,
      pix_enabled = EXCLUDED.pix_enabled,
      card_enabled = EXCLUDED.card_enabled,
      checkout_expiration_minutes = EXCLUDED.checkout_expiration_minutes,
      fee_config_json = EXCLUDED.fee_config_json,
      updated_at = NOW()
    RETURNING *`,
    [
      tenantId,
      provider,
      nextEnabled,
      nextSandbox,
      nextPixEnabled,
      nextCardEnabled,
      expMinutes,
      JSON.stringify(nextFees),
    ]
  );

  return formatProviderConfig(rows[0], config);
}

async function recordPaymentAttempt(
  db,
  {
    tenantId,
    paymentId = null,
    orderId = null,
    provider,
    action,
    status,
    httpStatus = null,
    errorCode = null,
    errorMessage = null,
    sanitizedMeta = {},
  }
) {
  await db.query(
    `INSERT INTO payment_attempts (
      tenant_id, payment_id, order_id, provider, action, status,
      http_status, error_code, error_message, sanitized_meta_json
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)`,
    [
      tenantId,
      paymentId,
      orderId,
      provider,
      action,
      status,
      httpStatus,
      errorCode ? String(errorCode).slice(0, 80) : null,
      errorMessage ? sanitizeErrorMessage(errorMessage) : null,
      JSON.stringify(sanitizeGatewayObject(sanitizedMeta || {})),
    ]
  );
}

/**
 * Create (or idempotently replay/reuse) a Mercado Pago Checkout Pro session on the backend.
 */
export async function createPaymentSession(
  db,
  { orderId, orderCode, provider = 'MERCADO_PAGO', idempotencyKey } = {},
  tenantId = 1,
  { config = {}, fetcher = globalThis.fetch, actor = null, publicView = false, _retryWaitDepth = 0 } = {}
) {
  const formatOut = publicView ? formatPublicPaymentSummary : formatPaymentSummary;
  const normalizedProvider = normalizePaymentProvider(provider);
  const cleanIdemKey = normalizeIdempotencyKey(idempotencyKey);
  const adapter = getPaymentProviderAdapter(normalizedProvider, config);
  const gatewayCfg = await getPaymentProviderConfig(db, tenantId, config, normalizedProvider);

  if (!gatewayCfg.enabled) {
    const err = new Error('O gateway de pagamento online não está habilitado para este estabelecimento.');
    err.status = 400;
    err.code = 'PAYMENT_GATEWAY_DISABLED';
    throw err;
  }

  adapter.assertSandboxAllowed(gatewayCfg.sandboxMode);

  const txDraft = await withTransaction(db, async (client) => {
    const whereClause = orderId
      ? `ord.id = $1 AND ord.tenant_id = $2`
      : `UPPER(ord.order_code) = UPPER($1) AND ord.tenant_id = $2`;
    const lookupParam = orderId ? Number(orderId) : String(orderCode || '').trim();

    if (!lookupParam) {
      const err = new Error('Informe o pedido para iniciar a sessão de pagamento.');
      err.status = 400;
      err.code = 'VALIDATION_ERROR';
      throw err;
    }

    const { rows: orderRows } = await client.query(
      `SELECT * FROM orders AS ord WHERE ${whereClause} LIMIT 1 FOR UPDATE`,
      [lookupParam, tenantId]
    );
    if (orderRows.length === 0) {
      const err = new Error('Pedido não encontrado.');
      err.status = 404;
      err.code = 'ORDER_NOT_FOUND';
      throw err;
    }
    const order = orderRows[0];

    if (publicView && !['PIX', 'CARTAO'].includes(String(order.payment_method || '').toUpperCase())) {
      const err = new Error('Pagamento online disponível apenas para pedidos via PIX ou Cartão.');
      err.status = 400;
      err.code = 'PAYMENT_METHOD_NOT_ONLINE';
      throw err;
    }

    if (order.status === 'CANCELADO' || order.status === 'ENTREGUE') {
      const err = new Error('Não é possível iniciar pagamento para um pedido já finalizado ou cancelado.');
      err.status = 409;
      err.code = 'ORDER_NOT_PAYABLE';
      throw err;
    }
    if (order.payment_status === 'APROVADO') {
      const err = new Error('O pagamento deste pedido já foi aprovado.');
      err.status = 409;
      err.code = 'PAYMENT_ALREADY_APPROVED';
      throw err;
    }
    if (roundMoney(order.total) <= 0) {
      const err = new Error('Pedido sem valor positivo para cobrança no gateway.');
      err.status = 400;
      err.code = 'VALIDATION_ERROR';
      throw err;
    }

    if (cleanIdemKey) {
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
        `docie:payidem:${tenantId}:${cleanIdemKey}`,
      ]);
      const { rows: idemRows } = await client.query(
        `SELECT * FROM payments WHERE tenant_id = $1 AND idempotency_key = $2 LIMIT 1 FOR UPDATE`,
        [tenantId, cleanIdemKey]
      );
      if (idemRows.length > 0) {
        const existing = idemRows[0];
        if (existing.order_id !== order.id) {
          const err = new Error('Esta chave de idempotência já pertence a outro pedido.');
          err.status = 409;
          err.code = 'IDEMPOTENCY_KEY_CONFLICT';
          throw err;
        }
        const isNotExpired =
          !existing.expires_at || new Date(existing.expires_at).getTime() > Date.now();
        if (existing.status === 'AGUARDANDO_PAGAMENTO' && isNotExpired) {
          if (existing.checkout_url) {
            return { existingPayment: existing, idempotentReplay: true, order };
          }
          const ageMs = Date.now() - new Date(existing.created_at).getTime();
          if (ageMs < 30000) {
            return { waitForPaymentId: existing.id, order };
          }
          await client.query(
            `UPDATE payments
             SET status = 'CANCELADO',
                 provider_status = 'stale_draft_released',
                 idempotency_key = NULL,
                 updated_at = NOW()
             WHERE id = $1 AND tenant_id = $2`,
            [existing.id, tenantId]
          );
        } else {
          // Release idempotency_key from failed/cancelled/expired attempts so retries succeed
          await client.query(
            `UPDATE payments SET idempotency_key = NULL, updated_at = NOW() WHERE id = $1 AND tenant_id = $2`,
            [existing.id, tenantId]
          );
        }
      }
    }

    // Reuse an active non-expired Checkout Pro session (or wait for an in-flight draft) for the same order
    const { rows: activeRows } = await client.query(
      `SELECT * FROM payments
       WHERE tenant_id = $1
         AND order_id = $2
         AND provider = $3
         AND status = 'AGUARDANDO_PAGAMENTO'
         AND (expires_at IS NULL OR expires_at > NOW())
         AND (checkout_url IS NOT NULL OR created_at > NOW() - INTERVAL '30 seconds')
       ORDER BY id DESC
       LIMIT 1`,
      [tenantId, order.id, normalizedProvider]
    );
    if (activeRows.length > 0) {
      if (activeRows[0].checkout_url) {
        return { existingPayment: activeRows[0], idempotentReplay: true, order };
      }
      return { waitForPaymentId: activeRows[0].id, order };
    }

    const { rows: items } = await client.query(
      `SELECT * FROM order_items WHERE order_id = $1 ORDER BY id`,
      [order.id]
    );

    const internalReference = generateInternalPaymentRef();
    const { rows: insertedRows } = await client.query(
      `INSERT INTO payments (
        tenant_id, order_id, provider, internal_reference, sandbox_mode,
        status, amount, currency, idempotency_key, metadata_json
      ) VALUES ($1, $2, $3, $4, $5, 'AGUARDANDO_PAGAMENTO', $6, 'BRL', $7, $8::jsonb)
      RETURNING *`,
      [
        tenantId,
        order.id,
        normalizedProvider,
        internalReference,
        gatewayCfg.sandboxMode,
        roundMoney(order.total),
        cleanIdemKey,
        JSON.stringify({ requestedBy: actor?.name || 'Cliente' }),
      ]
    );

    await client.query(
      `UPDATE orders SET payment_reference = $1, updated_at = NOW() WHERE id = $2 AND tenant_id = $3`,
      [internalReference, order.id, tenantId]
    );

    return {
      existingPayment: null,
      draftPayment: insertedRows[0],
      order,
      items,
      idempotentReplay: false,
    };
  });

  if (txDraft.waitForPaymentId) {
    const waited = await waitForDraftCheckout(db, txDraft.waitForPaymentId, tenantId);
    if (waited.status === 'READY' && waited.payment) {
      return {
        payment: formatOut(waited.payment),
        idempotentReplay: true,
      };
    }
    if (['CANCELADO', 'EXPIRADO', 'RECUSADO', 'MISSING'].includes(waited.status) && _retryWaitDepth < 1) {
      return createPaymentSession(
        db,
        { orderId, orderCode, provider, idempotencyKey },
        tenantId,
        { config, fetcher, actor, publicView, _retryWaitDepth: _retryWaitDepth + 1 }
      );
    }
    const err = new Error('Sessão de pagamento já está em criação. Aguarde instantes e tente novamente.');
    err.status = 409;
    err.code = 'PAYMENT_SESSION_IN_PROGRESS';
    throw err;
  }

  if (txDraft.existingPayment) {
    return {
      payment: formatOut(txDraft.existingPayment),
      idempotentReplay: Boolean(txDraft.idempotentReplay),
    };
  }

  const { draftPayment, order, items } = txDraft;

  try {
    const session = await adapter.createCheckoutSession(
      {
        order,
        items,
        internalReference: draftPayment.internal_reference,
        sandboxMode: gatewayCfg.sandboxMode,
        pixEnabled: gatewayCfg.pixEnabled,
        cardEnabled: gatewayCfg.cardEnabled,
        expirationMinutes: gatewayCfg.checkoutExpirationMinutes,
        idempotencyKey: cleanIdemKey || draftPayment.internal_reference,
      },
      fetcher
    );

    const updatedPayment = await withTransaction(db, async (client) => {
      // Acquire canonical lock order (orders -> payments) before updating payments / inserting payment_attempts (FK orders)
      await client.query(
        `SELECT id FROM orders WHERE id = $1 AND tenant_id = $2 LIMIT 1 FOR UPDATE`,
        [order.id, tenantId]
      );
      const { rows } = await client.query(
        `UPDATE payments
         SET provider_preference_id = $1,
             checkout_url = $2,
             expires_at = $3,
             metadata_json = metadata_json || $4::jsonb,
             updated_at = NOW()
         WHERE id = $5 AND tenant_id = $6
         RETURNING *`,
        [
          session.providerPreferenceId,
          session.checkoutUrl,
          session.expiresAt,
          JSON.stringify(session.sanitizedMeta || {}),
          draftPayment.id,
          tenantId,
        ]
      );
      await recordPaymentAttempt(client, {
        tenantId,
        paymentId: draftPayment.id,
        orderId: order.id,
        provider: normalizedProvider,
        action: 'CREATE_SESSION',
        status: 'SUCCESS',
        httpStatus: 201,
        sanitizedMeta: session.sanitizedMeta,
      });
      return rows[0];
    });

    return {
      payment: formatOut(updatedPayment),
      idempotentReplay: false,
    };
  } catch (err) {
    await db
      .query(
        `UPDATE payments
         SET status = 'CANCELADO',
             provider_status = 'session_creation_failed',
             idempotency_key = NULL,
             updated_at = NOW()
         WHERE id = $1 AND tenant_id = $2`,
        [draftPayment.id, tenantId]
      )
      .catch(() => {});

    await recordPaymentAttempt(db, {
      tenantId,
      paymentId: draftPayment.id,
      orderId: order.id,
      provider: normalizedProvider,
      action: 'CREATE_SESSION',
      status: 'FAILED',
      httpStatus: err.providerHttpStatus || err.status || 502,
      errorCode: err.code || 'CREATE_SESSION_FAILED',
      errorMessage: err.providerMessage || err.message,
      sanitizedMeta: err.providerDetails || {},
    }).catch(() => {});

    throw err;
  }
}

async function shouldPropagateToOrder(client, order, payment, nextStatus, tenantId) {
  const { rows } = await client.query(
    `SELECT EXISTS (
       SELECT 1 FROM payments
       WHERE order_id = $1
         AND tenant_id = $2
         AND id <> $3
         AND status IN ('APROVADO', 'ESTORNADO_PARCIAL', 'ESTORNADO')
     ) AS other_paid`,
    [order.id, tenantId, payment.id]
  );
  const otherPaidExists = Boolean(rows[0]?.other_paid);
  const isFinancialSuccess = ['APROVADO', 'ESTORNADO_PARCIAL', 'ESTORNADO'].includes(nextStatus);
  const orderAlreadyPaid =
    ['APROVADO', 'ESTORNADO_PARCIAL', 'ESTORNADO'].includes(order.payment_status) || otherPaidExists;
  const isCurrentOrderRef =
    !order.payment_reference || order.payment_reference === payment.internal_reference;

  if (!isFinancialSuccess && (orderAlreadyPaid || !isCurrentOrderRef)) {
    return {
      propagatePaymentStatus: false,
      updateOrderReference: false,
      allowExpireCancelOrder: false,
    };
  }

  return {
    propagatePaymentStatus: true,
    updateOrderReference: nextStatus === 'APROVADO' && !isCurrentOrderRef,
    allowExpireCancelOrder: nextStatus === 'EXPIRADO' && isCurrentOrderRef && !orderAlreadyPaid,
  };
}

/**
 * Atomically apply verified provider payment state onto `payments` and `orders` inside an open transaction.
 * Locks must already be held on `order` and `payment` (`FOR UPDATE`).
 */
export async function applyProviderPaymentState(
  client,
  payment,
  order,
  providerData,
  tenantId,
  { source = 'WEBHOOK', actor = null } = {}
) {
  const nextStatus = providerData.status;

  if (
    ['APROVADO', 'ESTORNADO_PARCIAL', 'ESTORNADO'].includes(nextStatus) &&
    providerData.amount !== undefined &&
    providerData.amount !== null &&
    roundMoney(providerData.amount) !== roundMoney(payment.amount)
  ) {
    const err = new Error(
      `Divergência de valor no pagamento (${providerData.amount} vs pedido ${payment.amount}).`
    );
    err.status = 409;
    err.code = 'PAYMENT_AMOUNT_MISMATCH';
    throw err;
  }

  const incomingUpdatedAt = providerData.providerUpdatedAt
    ? new Date(providerData.providerUpdatedAt).getTime()
    : null;
  const currentUpdatedAt = payment.provider_updated_at
    ? new Date(payment.provider_updated_at).getTime()
    : null;

  const isStaleTimestamp =
    currentUpdatedAt !== null &&
    incomingUpdatedAt !== null &&
    incomingUpdatedAt < currentUpdatedAt;

  if (!canAdvancePaymentStatus(payment.status, nextStatus) || isStaleTimestamp) {
    return {
      payment,
      order,
      ignoredOutOfOrder: true,
    };
  }

  const refundedAmount = roundMoney(
    providerData.refundedAmount !== undefined
      ? providerData.refundedAmount
      : payment.refunded_amount || 0
  );
  const feeAmount =
    providerData.feeAmount !== undefined && providerData.feeAmount !== null
      ? roundMoney(providerData.feeAmount)
      : payment.fee_amount;
  const netAmount =
    providerData.netAmount !== undefined && providerData.netAmount !== null
      ? roundMoney(providerData.netAmount)
      : payment.net_amount;

  const { rows: updatedPaymentRows } = await client.query(
    `UPDATE payments
     SET status = $1,
         provider_payment_id = COALESCE($2, provider_payment_id),
         provider_status = COALESCE($3, provider_status),
         provider_status_detail = COALESCE($4, provider_status_detail),
         payment_method_type = COALESCE($5, payment_method_type),
         payment_method_id = COALESCE($6, payment_method_id),
         refunded_amount = $7,
         fee_amount = COALESCE($8, fee_amount),
         net_amount = COALESCE($9, net_amount),
         paid_at = COALESCE($10, paid_at),
         provider_updated_at = COALESCE($11, provider_updated_at),
         last_event_at = NOW(),
         metadata_json = metadata_json || $12::jsonb,
         updated_at = NOW()
     WHERE id = $13 AND tenant_id = $14
     RETURNING *`,
    [
      nextStatus,
      providerData.providerPaymentId || null,
      providerData.providerStatus || null,
      providerData.providerStatusDetail || null,
      providerData.paymentMethodType || null,
      providerData.paymentMethodId || null,
      refundedAmount,
      feeAmount,
      netAmount,
      providerData.paidAt || null,
      providerData.providerUpdatedAt || null,
      JSON.stringify(sanitizeGatewayObject(providerData.sanitizedMeta || {})),
      payment.id,
      tenantId,
    ]
  );

  const prop = await shouldPropagateToOrder(client, order, payment, nextStatus, tenantId);
  let updatedOrder = order;
  if (prop.propagatePaymentStatus) {
    const { rows: updatedOrderRows } = await client.query(
      `UPDATE orders
       SET payment_status = $1,
           payment_reference = CASE WHEN $4 THEN $5 ELSE payment_reference END,
           updated_at = NOW()
       WHERE id = $2 AND tenant_id = $3
       RETURNING *`,
      [nextStatus, order.id, tenantId, prop.updateOrderReference, payment.internal_reference]
    );
    updatedOrder = updatedOrderRows[0] || order;
  }

  // Expiration cancels still-pending orders and restores stock/coupon atomically only for the active attempt
  if (prop.allowExpireCancelOrder && order.status === 'PENDENTE' && order.stock_deducted) {
    const { rows: orderItems } = await client.query(
      `SELECT * FROM order_items WHERE order_id = $1 ORDER BY id`,
      [order.id]
    );
    const { touchedStockIds } = await adjustStockForOrder(
      client,
      order.id,
      orderItems,
      'RETURN',
      tenantId
    );
    if (order.coupon_id) {
      await client.query(
        `UPDATE coupons
         SET used_count = GREATEST(0, used_count - 1)
         WHERE id = $1 AND tenant_id = $2`,
        [order.coupon_id, tenantId]
      );
    }
    const { rows: expiredOrderRows } = await client.query(
      `UPDATE orders
       SET status = 'CANCELADO',
           stock_deducted = FALSE,
           cancellation_reason = 'Pagamento expirado',
           cancelled_at = NOW(),
           updated_at = NOW()
       WHERE id = $1 AND tenant_id = $2
       RETURNING *`,
      [order.id, tenantId]
    );
    updatedOrder = expiredOrderRows[0] || updatedOrder;

    await client.query(
      `INSERT INTO order_status_history (
        tenant_id, order_id, from_status, to_status, reason, actor_user_id, actor_name, source
      ) VALUES ($1, $2, $3, 'CANCELADO', 'Pagamento expirado no gateway', $4, $5, 'PAYMENT_GATEWAY')`,
      [tenantId, order.id, order.status, actor?.id || null, actor?.name || source]
    );

    await enqueueAvailabilitySyncForMenuItems(
      client,
      orderItems.map((i) => i.menu_item_id),
      tenantId
    );
    await recalculateStockImpact(client, touchedStockIds, tenantId);
  }

  return {
    payment: updatedPaymentRows[0],
    order: updatedOrder,
    ignoredOutOfOrder: false,
  };
}

/**
 * Verify, deduplicate, confirm against provider API, and reconcile payment webhook events.
 */
export async function processPaymentWebhook(
  db,
  { providerName = 'MERCADO_PAGO', headers = {}, query = {}, body = {} } = {},
  { config = {}, fetcher = globalThis.fetch, nowSeconds } = {}
) {
  const provider = normalizePaymentProvider(providerName);
  const adapter = getPaymentProviderAdapter(provider, config);
  const notification = adapter.parseWebhookNotification({ headers, query, body });

  const sigCheck = adapter.verifyWebhookSignature({
    xSignature: notification.xSignature,
    xRequestId: notification.requestId,
    dataId: notification.resourceId,
    nowSeconds,
  });

  if (!sigCheck.valid) {
    const rejectedKey = `rejected:${Date.now()}:${crypto.randomBytes(6).toString('hex')}`;
    await db
      .query(
        `INSERT INTO payment_webhook_events (
          tenant_id, provider, event_key, external_event_id, external_resource_id,
          request_id, topic, action, signature_valid, processing_status, sanitized_payload_json, error_message
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, FALSE, 'REJECTED', $9::jsonb, $10)`,
        [
          config.defaultTenantId || 1,
          provider,
          rejectedKey,
          notification.externalEventId,
          notification.resourceId,
          notification.requestId,
          notification.topic || null,
          notification.action || null,
          JSON.stringify(notification.sanitizedPayload || {}),
          sigCheck.reason || 'invalid_signature',
        ]
      )
      .catch(() => {});

    const err = new Error('Assinatura de webhook de pagamento inválida.');
    err.status = 401;
    err.code = 'WEBHOOK_INVALID_SIGNATURE';
    throw err;
  }

  const eventKey = notification.externalEventId
    ? `evt:${notification.externalEventId}`
    : `res:${notification.topic || 'payment'}:${notification.resourceId || 'none'}:${notification.action || 'notify'}:${notification.requestId || 'noreq'}`;

  const { rows: insertedEvt } = await db.query(
    `INSERT INTO payment_webhook_events (
      tenant_id, provider, event_key, external_event_id, external_resource_id,
      request_id, topic, action, signature_valid, processing_status, sanitized_payload_json
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, TRUE, 'RECEIVED', $9::jsonb)
    ON CONFLICT (provider, event_key) DO UPDATE
      SET processing_status = 'RECEIVED',
          error_message = NULL,
          request_id = EXCLUDED.request_id
      WHERE payment_webhook_events.processing_status = 'FAILED'
    RETURNING id`,
    [
      config.defaultTenantId || 1,
      provider,
      eventKey,
      notification.externalEventId,
      notification.resourceId,
      notification.requestId,
      notification.topic || null,
      notification.action || null,
      JSON.stringify(notification.sanitizedPayload || {}),
    ]
  );

  if (insertedEvt.length === 0) {
    return {
      accepted: true,
      duplicate: true,
      processingStatus: 'DUPLICATE',
    };
  }
  const eventRowId = insertedEvt[0].id;

  if (!notification.resourceId || (notification.topic && notification.topic !== 'payment')) {
    await db.query(
      `UPDATE payment_webhook_events
       SET processing_status = 'PROCESSED', processed_at = NOW()
       WHERE id = $1`,
      [eventRowId]
    );
    return {
      accepted: true,
      duplicate: false,
      ignoredTopic: notification.topic || 'unknown',
      processingStatus: 'PROCESSED',
    };
  }

  let providerData;
  try {
    // Requirement 6: confirm payment status directly with provider API instead of trusting webhook body
    providerData = await adapter.getPaymentStatus(notification.resourceId, fetcher);
  } catch (err) {
    await db
      .query(
        `UPDATE payment_webhook_events
         SET processing_status = 'FAILED', error_message = $2, processed_at = NOW()
         WHERE id = $1`,
        [eventRowId, sanitizeErrorMessage(err.providerMessage || err.message, 'Erro ao consultar provedor')]
      )
      .catch(() => {});
    throw err;
  }

  let txResult;
  try {
    txResult = await withTransaction(db, async (client) => {
      // Lightweight lookup first so locks are always acquired in canonical order: orders -> payments
      let paymentRef = null;
      const { rows: byPayId } = await client.query(
        `SELECT id, order_id, tenant_id FROM payments
         WHERE provider = $1 AND provider_payment_id = $2
         LIMIT 1`,
        [provider, providerData.providerPaymentId]
      );
      paymentRef = byPayId[0] || null;

      if (!paymentRef && providerData.externalReference) {
        const { rows: byRef } = await client.query(
          `SELECT id, order_id, tenant_id FROM payments
           WHERE internal_reference = $1 AND provider = $2
           LIMIT 1`,
          [providerData.externalReference, provider]
        );
        paymentRef = byRef[0] || null;
      }

      if (!paymentRef) {
        await client.query(
          `UPDATE payment_webhook_events
           SET processing_status = 'IGNORED_OUT_OF_ORDER',
               error_message = 'Pagamento local não encontrado para referência informada.',
               processed_at = NOW()
           WHERE id = $1`,
          [eventRowId]
        );
        return {
          accepted: true,
          duplicate: false,
          unmatched: true,
          processingStatus: 'IGNORED_OUT_OF_ORDER',
        };
      }

      // Canonical lock ordering: orders first, then payments
      const { rows: orderRows } = await client.query(
        `SELECT * FROM orders WHERE id = $1 AND tenant_id = $2 LIMIT 1 FOR UPDATE`,
        [paymentRef.order_id, paymentRef.tenant_id]
      );
      const { rows: lockedPayRows } = await client.query(
        `SELECT * FROM payments WHERE id = $1 AND tenant_id = $2 LIMIT 1 FOR UPDATE`,
        [paymentRef.id, paymentRef.tenant_id]
      );
      const order = orderRows[0];
      const payment = lockedPayRows[0];

      if (notification.liveMode !== null && notification.liveMode !== undefined) {
        const expectedLiveMode = !Boolean(payment.sandbox_mode);
        if (Boolean(notification.liveMode) !== expectedLiveMode) {
          await client.query(
            `UPDATE payment_webhook_events
             SET tenant_id = $2,
                 processing_status = 'REJECTED',
                 error_message = 'Modo live/sandbox do webhook diverge da cobrança local.',
                 processed_at = NOW()
             WHERE id = $1`,
            [eventRowId, payment.tenant_id]
          );
          await recordPaymentAttempt(client, {
            tenantId: payment.tenant_id,
            paymentId: payment.id,
            orderId: payment.order_id,
            provider,
            action: 'WEBHOOK_SYNC',
            status: 'REJECTED',
            httpStatus: 400,
            errorCode: 'WEBHOOK_MODE_MISMATCH',
            errorMessage: 'Modo live/sandbox do webhook diverge da cobrança local.',
            sanitizedMeta: {
              webhookLiveMode: Boolean(notification.liveMode),
              paymentSandboxMode: Boolean(payment.sandbox_mode),
            },
          });
          return { modeMismatch: true };
        }
      }

      const previousStatus = payment.status;
      const applied = await applyProviderPaymentState(
        client,
        payment,
        order,
        providerData,
        payment.tenant_id,
        { source: 'WEBHOOK' }
      );
      const becameApproved =
        !applied.ignoredOutOfOrder &&
        previousStatus !== 'APROVADO' &&
        applied.payment?.status === 'APROVADO';

      const finalEvtStatus = applied.ignoredOutOfOrder ? 'IGNORED_OUT_OF_ORDER' : 'PROCESSED';
      await recordPaymentAttempt(client, {
        tenantId: payment.tenant_id,
        paymentId: payment.id,
        orderId: payment.order_id,
        provider,
        action: 'WEBHOOK_SYNC',
        status: 'SUCCESS',
        httpStatus: 200,
        sanitizedMeta: {
          ...providerData.sanitizedMeta,
          ignoredOutOfOrder: applied.ignoredOutOfOrder,
        },
      });

      await client.query(
        `UPDATE payment_webhook_events
         SET tenant_id = $2, processing_status = $3, processed_at = NOW()
         WHERE id = $1`,
        [eventRowId, payment.tenant_id, finalEvtStatus]
      );

      return {
        accepted: true,
        duplicate: false,
        ignoredOutOfOrder: applied.ignoredOutOfOrder,
        processingStatus: finalEvtStatus,
        payment: formatPaymentSummary(applied.payment, { includeCheckoutUrl: false }),
        _becameApproved: becameApproved,
        _approvedOrder: becameApproved ? applied.order : null,
      };
    });
  } catch (err) {
    await db
      .query(
        `UPDATE payment_webhook_events
         SET processing_status = 'FAILED', error_message = $2, processed_at = NOW()
         WHERE id = $1`,
        [eventRowId, sanitizeErrorMessage(err.providerMessage || err.message, 'Erro interno no webhook')]
      )
      .catch(() => {});
    throw err;
  }

  if (txResult?.modeMismatch) {
    const err = new Error('Modo live/sandbox do webhook incompatível com a cobrança.');
    err.status = 400;
    err.code = 'WEBHOOK_MODE_MISMATCH';
    throw err;
  }

  if (txResult?._becameApproved && txResult?._approvedOrder) {
    await dispatchOrderLifecycleEmail(
      db,
      {
        eventType: 'PAYMENT_APPROVED',
        order: txResult._approvedOrder,
        tenantId: txResult._approvedOrder.tenant_id,
      },
      { config, fetcher }
    );
  }

  if (txResult) {
    delete txResult._becameApproved;
    delete txResult._approvedOrder;
  }

  return txResult;
}

export async function getOrderPayments(db, orderId, tenantId = 1) {
  const { rows: orderRows } = await db.query(
    `SELECT id FROM orders WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
    [orderId, tenantId]
  );
  if (orderRows.length === 0) {
    const err = new Error('Pedido não encontrado.');
    err.status = 404;
    err.code = 'ORDER_NOT_FOUND';
    throw err;
  }

  const { rows: payments } = await db.query(
    `SELECT * FROM payments WHERE order_id = $1 AND tenant_id = $2 ORDER BY created_at DESC, id DESC`,
    [orderId, tenantId]
  );
  const { rows: refunds } = await db.query(
    `SELECT * FROM payment_refunds WHERE order_id = $1 AND tenant_id = $2 ORDER BY created_at DESC, id DESC`,
    [orderId, tenantId]
  );

  return {
    payments: payments.map((p) => formatPaymentSummary(p)),
    refunds,
  };
}

export async function getPaymentDetail(db, paymentId, tenantId = 1) {
  const { rows: payRows } = await db.query(
    `SELECT * FROM payments WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
    [paymentId, tenantId]
  );
  if (payRows.length === 0) {
    const err = new Error('Pagamento não encontrado.');
    err.status = 404;
    err.code = 'PAYMENT_NOT_FOUND';
    throw err;
  }
  const payment = payRows[0];
  const [{ rows: attempts }, { rows: refunds }] = await Promise.all([
    db.query(
      `SELECT id, action, status, http_status, error_code, error_message, sanitized_meta_json, created_at
       FROM payment_attempts
       WHERE payment_id = $1 AND tenant_id = $2
       ORDER BY created_at DESC, id DESC
       LIMIT 100`,
      [paymentId, tenantId]
    ),
    db.query(
      `SELECT id, provider_refund_id, amount, reason, status, actor_name, created_at
       FROM payment_refunds
       WHERE payment_id = $1 AND tenant_id = $2
       ORDER BY created_at DESC, id DESC
       LIMIT 100`,
      [paymentId, tenantId]
    ),
  ]);

  return {
    payment: formatPaymentSummary(payment),
    attempts,
    refunds,
  };
}

export async function syncPaymentStatus(
  db,
  paymentId,
  tenantId = 1,
  { providerPaymentId, config = {}, fetcher = globalThis.fetch, actor = null } = {}
) {
  const { rows: initialRows } = await db.query(
    `SELECT * FROM payments WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
    [paymentId, tenantId]
  );
  if (initialRows.length === 0) {
    const err = new Error('Pagamento não encontrado.');
    err.status = 404;
    err.code = 'PAYMENT_NOT_FOUND';
    throw err;
  }
  const current = initialRows[0];
  const requestedProviderPayId = providerPaymentId ? String(providerPaymentId).trim() : '';
  if (
    requestedProviderPayId &&
    current.provider_payment_id &&
    requestedProviderPayId !== String(current.provider_payment_id)
  ) {
    const err = new Error(
      'O ID informado no provedor diverge da transação já vinculada a este pagamento.'
    );
    err.status = 409;
    err.code = 'PAYMENT_ID_MISMATCH';
    throw err;
  }

  const targetProviderPayId = String(requestedProviderPayId || current.provider_payment_id || '').trim();
  if (!targetProviderPayId) {
    const err = new Error(
      'Este pagamento ainda não possui identificador de transação no provedor para consulta.'
    );
    err.status = 400;
    err.code = 'VALIDATION_ERROR';
    throw err;
  }

  const adapter = getPaymentProviderAdapter(current.provider, config);
  let providerData;
  try {
    providerData = await adapter.getPaymentStatus(targetProviderPayId, fetcher);
  } catch (err) {
    await recordPaymentAttempt(db, {
      tenantId,
      paymentId: current.id,
      orderId: current.order_id,
      provider: current.provider,
      action: 'MANUAL_SYNC',
      status: 'FAILED',
      httpStatus: err.providerHttpStatus || err.status || 502,
      errorCode: err.code || 'SYNC_FAILED',
      errorMessage: err.providerMessage || err.message,
      sanitizedMeta: err.providerDetails || {},
    }).catch(() => {});
    throw err;
  }

  if (!providerData.externalReference || providerData.externalReference !== current.internal_reference) {
    await recordPaymentAttempt(db, {
      tenantId,
      paymentId: current.id,
      orderId: current.order_id,
      provider: current.provider,
      action: 'MANUAL_SYNC',
      status: 'REJECTED',
      httpStatus: 409,
      errorCode: 'PAYMENT_REFERENCE_MISMATCH',
      errorMessage: 'Referência externa do provedor não corresponde a este pagamento.',
      sanitizedMeta: {
        expected: current.internal_reference,
        received: providerData.externalReference || null,
      },
    }).catch(() => {});
    const err = new Error('A transação retornada pelo provedor não pertence a este pagamento.');
    err.status = 409;
    err.code = 'PAYMENT_REFERENCE_MISMATCH';
    throw err;
  }

  const syncResult = await withTransaction(db, async (client) => {
    const { rows: orderRows } = await client.query(
      `SELECT * FROM orders WHERE id = $1 AND tenant_id = $2 LIMIT 1 FOR UPDATE`,
      [current.order_id, tenantId]
    );
    const { rows: lockedPayRows } = await client.query(
      `SELECT * FROM payments WHERE id = $1 AND tenant_id = $2 LIMIT 1 FOR UPDATE`,
      [current.id, tenantId]
    );
    const previousStatus = lockedPayRows[0].status;
    const applied = await applyProviderPaymentState(
      client,
      lockedPayRows[0],
      orderRows[0],
      providerData,
      tenantId,
      { source: 'MANUAL_SYNC', actor }
    );
    const becameApproved =
      !applied.ignoredOutOfOrder &&
      previousStatus !== 'APROVADO' &&
      applied.payment?.status === 'APROVADO';

    await recordPaymentAttempt(client, {
      tenantId,
      paymentId: current.id,
      orderId: current.order_id,
      provider: current.provider,
      action: 'MANUAL_SYNC',
      status: 'SUCCESS',
      httpStatus: 200,
      sanitizedMeta: providerData.sanitizedMeta,
    });
    return {
      payment: formatPaymentSummary(applied.payment),
      order: applied.order,
      ignoredOutOfOrder: applied.ignoredOutOfOrder,
      _becameApproved: becameApproved,
    };
  });

  if (syncResult._becameApproved && syncResult.order) {
    await dispatchOrderLifecycleEmail(
      db,
      {
        eventType: 'PAYMENT_APPROVED',
        order: syncResult.order,
        tenantId: syncResult.order.tenant_id || tenantId,
      },
      { config, fetcher }
    );
  }
  delete syncResult._becameApproved;
  return syncResult;
}

export async function cancelGatewayPayment(
  db,
  paymentId,
  tenantId = 1,
  { reason, config = {}, fetcher = globalThis.fetch, actor = null } = {}
) {
  const { rows: initialRows } = await db.query(
    `SELECT * FROM payments WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
    [paymentId, tenantId]
  );
  if (initialRows.length === 0) {
    const err = new Error('Pagamento não encontrado.');
    err.status = 404;
    err.code = 'PAYMENT_NOT_FOUND';
    throw err;
  }
  const current = initialRows[0];

  if (current.status === 'CANCELADO') {
    return { payment: formatPaymentSummary(current), alreadyCancelled: true };
  }
  if (current.status !== 'AGUARDANDO_PAGAMENTO') {
    const err = new Error(
      `Apenas cobranças pendentes podem ser canceladas (status atual: ${current.status}; use estorno para pagamentos aprovados).`
    );
    err.status = 409;
    err.code = 'PAYMENT_CANNOT_CANCEL';
    throw err;
  }

  let providerMeta = {};
  if (current.provider_payment_id) {
    const adapter = getPaymentProviderAdapter(current.provider, config);
    try {
      const cancelRes = await adapter.cancelPayment(
        current.provider_payment_id,
        { idempotencyKey: `cancel_${current.internal_reference}` },
        fetcher
      );
      providerMeta = cancelRes.sanitizedMeta || {};
    } catch (err) {
      await recordPaymentAttempt(db, {
        tenantId,
        paymentId: current.id,
        orderId: current.order_id,
        provider: current.provider,
        action: 'CANCEL_PAYMENT',
        status: 'FAILED',
        httpStatus: err.providerHttpStatus || err.status || 502,
        errorCode: err.code || 'CANCEL_FAILED',
        errorMessage: err.providerMessage || err.message,
        sanitizedMeta: err.providerDetails || {},
      }).catch(() => {});
      throw err;
    }
  }

  return withTransaction(db, async (client) => {
    const { rows: orderRows } = await client.query(
      `SELECT * FROM orders WHERE id = $1 AND tenant_id = $2 LIMIT 1 FOR UPDATE`,
      [current.order_id, tenantId]
    );
    const { rows: lockedPay } = await client.query(
      `SELECT * FROM payments WHERE id = $1 AND tenant_id = $2 LIMIT 1 FOR UPDATE`,
      [current.id, tenantId]
    );
    const payRow = lockedPay[0];
    if (payRow.status === 'CANCELADO') {
      return { payment: formatPaymentSummary(payRow), order: orderRows[0], alreadyCancelled: true };
    }
    if (payRow.status !== 'AGUARDANDO_PAGAMENTO') {
      const err = new Error('Status do pagamento alterou durante o cancelamento.');
      err.status = 409;
      err.code = 'PAYMENT_CANNOT_CANCEL';
      throw err;
    }

    const { rows: updatedPay } = await client.query(
      `UPDATE payments
       SET status = 'CANCELADO',
           provider_status = 'cancelled',
           provider_status_detail = $1,
           updated_at = NOW()
       WHERE id = $2 AND tenant_id = $3
       RETURNING *`,
      [reason ? String(reason).trim().slice(0, 120) : 'cancelled_by_admin', payRow.id, tenantId]
    );

    const prop = await shouldPropagateToOrder(client, orderRows[0], payRow, 'CANCELADO', tenantId);
    let updatedOrder = orderRows[0];
    if (prop.propagatePaymentStatus) {
      const { rows: updatedOrderRows } = await client.query(
        `UPDATE orders
         SET payment_status = 'CANCELADO', updated_at = NOW()
         WHERE id = $1 AND tenant_id = $2
         RETURNING *`,
        [payRow.order_id, tenantId]
      );
      updatedOrder = updatedOrderRows[0] || orderRows[0];
    }
    await recordPaymentAttempt(client, {
      tenantId,
      paymentId: payRow.id,
      orderId: payRow.order_id,
      provider: payRow.provider,
      action: 'CANCEL_PAYMENT',
      status: 'SUCCESS',
      httpStatus: 200,
      sanitizedMeta: { ...providerMeta, actor: actor?.name || 'Operador' },
    });
    return {
      payment: formatPaymentSummary(updatedPay[0]),
      order: updatedOrder,
      alreadyCancelled: false,
    };
  });
}

export async function refundGatewayPayment(
  db,
  paymentId,
  tenantId = 1,
  { amount, reason, idempotencyKey, config = {}, fetcher = globalThis.fetch, actor = null } = {}
) {
  const callerIdemKey = normalizeIdempotencyKey(idempotencyKey);
  const cleanIdemKey =
    callerIdemKey || `refund_${paymentId}_${crypto.randomBytes(6).toString('hex')}`;
  const cleanReason = reason ? String(reason).trim().slice(0, 300) : null;

  // Reserve refund balance as PENDING inside canonical locks (orders -> payments) before external API call
  const preCheck = await withTransaction(db, async (client) => {
    const { rows: payRefRows } = await client.query(
      `SELECT order_id FROM payments WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
      [paymentId, tenantId]
    );
    if (payRefRows.length === 0) {
      const err = new Error('Pagamento não encontrado.');
      err.status = 404;
      err.code = 'PAYMENT_NOT_FOUND';
      throw err;
    }

    await client.query(
      `SELECT id FROM orders WHERE id = $1 AND tenant_id = $2 LIMIT 1 FOR UPDATE`,
      [payRefRows[0].order_id, tenantId]
    );
    const { rows: payRows } = await client.query(
      `SELECT * FROM payments WHERE id = $1 AND tenant_id = $2 LIMIT 1 FOR UPDATE`,
      [paymentId, tenantId]
    );
    const payment = payRows[0];

    if (callerIdemKey) {
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
        `docie:refund:${tenantId}:${callerIdemKey}`,
      ]);
      const { rows: existingRefundRows } = await client.query(
        `SELECT * FROM payment_refunds WHERE tenant_id = $1 AND idempotency_key = $2 LIMIT 1`,
        [tenantId, callerIdemKey]
      );
      if (existingRefundRows.length > 0) {
        const existingRefund = existingRefundRows[0];
        if (existingRefund.payment_id !== payment.id) {
          const err = new Error('Esta chave de idempotência já pertence a outro pagamento.');
          err.status = 409;
          err.code = 'IDEMPOTENCY_KEY_CONFLICT';
          throw err;
        }
        if (existingRefund.status === 'APPROVED') {
          return { replay: true, refund: existingRefund, payment };
        }
        if (existingRefund.status === 'PENDING') {
          return { waitForRefundId: existingRefund.id, paymentId: payment.id };
        }
      }
    }

    if (payment.status !== 'APROVADO' && payment.status !== 'ESTORNADO_PARCIAL') {
      const err = new Error(`Estorno disponível apenas para pagamentos aprovados (atual: ${payment.status}).`);
      err.status = 409;
      err.code = 'PAYMENT_CANNOT_REFUND';
      throw err;
    }
    if (!payment.provider_payment_id) {
      const err = new Error('Pagamento não possui ID de transação no provedor para estorno.');
      err.status = 400;
      err.code = 'VALIDATION_ERROR';
      throw err;
    }

    const { rows: pendingRows } = await client.query(
      `SELECT COALESCE(SUM(amount), 0) AS pending_amount
       FROM payment_refunds
       WHERE payment_id = $1 AND tenant_id = $2 AND status = 'PENDING'`,
      [payment.id, tenantId]
    );
    const pendingAmount = roundMoney(pendingRows[0]?.pending_amount || 0);
    const remaining = roundMoney(
      subMoney(subMoney(payment.amount, payment.refunded_amount || 0), pendingAmount)
    );
    if (remaining <= 0) {
      const err = new Error(
        pendingAmount > 0
          ? 'Existe outro estorno em andamento para este pagamento.'
          : 'Valor total deste pagamento já foi estornado.'
      );
      err.status = 409;
      err.code = pendingAmount > 0 ? 'REFUND_IN_PROGRESS' : 'PAYMENT_ALREADY_REFUNDED';
      throw err;
    }

    let refundAmount = remaining;
    if (amount !== undefined && amount !== null && amount !== '') {
      const parsed = Number(String(amount).replace(',', '.'));
      if (!Number.isFinite(parsed) || parsed <= 0) {
        const err = new Error('Valor de estorno deve ser maior que zero.');
        err.status = 400;
        err.code = 'VALIDATION_ERROR';
        throw err;
      }
      refundAmount = roundMoney(parsed);
      if (refundAmount > remaining) {
        const err = new Error(
          `Valor de estorno (R$ ${refundAmount.toFixed(2)}) excede o saldo disponível (R$ ${remaining.toFixed(2)}).`
        );
        err.status = 400;
        err.code = 'VALIDATION_ERROR';
        throw err;
      }
    }

    const { rows: pendingRefundRows } = await client.query(
      `INSERT INTO payment_refunds (
        tenant_id, payment_id, order_id, provider, idempotency_key,
        amount, reason, status, actor_user_id, actor_name
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'PENDING', $8, $9)
      RETURNING *`,
      [
        tenantId,
        payment.id,
        payment.order_id,
        payment.provider,
        cleanIdemKey,
        refundAmount,
        cleanReason,
        actor?.id || null,
        actor?.name || 'Admin',
      ]
    );

    return { replay: false, payment, refundAmount, draftRefund: pendingRefundRows[0] };
  });

  if (preCheck.waitForRefundId) {
    const waited = await waitForPendingRefund(db, preCheck.waitForRefundId, tenantId);
    if (waited.status === 'APPROVED' && waited.refund) {
      const { rows: payRows } = await db.query(
        `SELECT * FROM payments WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
        [preCheck.paymentId, tenantId]
      );
      return {
        payment: formatPaymentSummary(payRows[0]),
        refund: waited.refund,
        idempotentReplay: true,
      };
    }
    const err = new Error('Estorno idêntico já está em processamento. Aguarde instantes.');
    err.status = 409;
    err.code = 'REFUND_IN_PROGRESS';
    throw err;
  }

  if (preCheck.replay) {
    return {
      payment: formatPaymentSummary(preCheck.payment),
      refund: preCheck.refund,
      idempotentReplay: true,
    };
  }

  const { payment: currentPay, refundAmount, draftRefund } = preCheck;
  const adapter = getPaymentProviderAdapter(currentPay.provider, config);
  let providerRefund;
  try {
    providerRefund = await adapter.refundPayment(
      currentPay.provider_payment_id,
      { amount: refundAmount, idempotencyKey: cleanIdemKey },
      fetcher
    );
  } catch (err) {
    await db
      .query(
        `UPDATE payment_refunds
         SET status = 'FAILED', idempotency_key = NULL
         WHERE id = $1 AND tenant_id = $2 AND status = 'PENDING'`,
        [draftRefund.id, tenantId]
      )
      .catch(() => {});

    await recordPaymentAttempt(db, {
      tenantId,
      paymentId: currentPay.id,
      orderId: currentPay.order_id,
      provider: currentPay.provider,
      action: 'REFUND_PAYMENT',
      status: 'FAILED',
      httpStatus: err.providerHttpStatus || err.status || 502,
      errorCode: err.code || 'REFUND_FAILED',
      errorMessage: err.providerMessage || err.message,
      sanitizedMeta: err.providerDetails || {},
    }).catch(() => {});
    throw err;
  }

  const appliedAmount = roundMoney(providerRefund.amount || refundAmount);

  return withTransaction(db, async (client) => {
    const { rows: orderRows } = await client.query(
      `SELECT * FROM orders WHERE id = $1 AND tenant_id = $2 LIMIT 1 FOR UPDATE`,
      [currentPay.order_id, tenantId]
    );
    const { rows: lockedPay } = await client.query(
      `SELECT * FROM payments WHERE id = $1 AND tenant_id = $2 LIMIT 1 FOR UPDATE`,
      [currentPay.id, tenantId]
    );
    const payRow = lockedPay[0];
    const order = orderRows[0];

    const { rows: refundRows } = await client.query(
      `UPDATE payment_refunds
       SET provider_refund_id = COALESCE($1, provider_refund_id),
           amount = $2,
           status = $3
       WHERE id = $4 AND tenant_id = $5
       RETURNING *`,
      [
        providerRefund.providerRefundId,
        appliedAmount,
        providerRefund.status || 'APPROVED',
        draftRefund.id,
        tenantId,
      ]
    );

    const { rows: sumRows } = await client.query(
      `SELECT COALESCE(SUM(amount), 0) AS total_refunded
       FROM payment_refunds
       WHERE payment_id = $1 AND tenant_id = $2 AND status = 'APPROVED'`,
      [payRow.id, tenantId]
    );
    const totalRefunded = Math.min(
      roundMoney(payRow.amount),
      roundMoney(sumRows[0]?.total_refunded || 0)
    );
    const isFullRefund = totalRefunded >= roundMoney(payRow.amount);
    const nextPaymentStatus = isFullRefund ? 'ESTORNADO' : 'ESTORNADO_PARCIAL';

    const { rows: updatedPay } = await client.query(
      `UPDATE payments
       SET status = $1,
           refunded_amount = $2,
           provider_status = $3,
           updated_at = NOW()
       WHERE id = $4 AND tenant_id = $5
       RETURNING *`,
      [
        nextPaymentStatus,
        totalRefunded,
        isFullRefund ? 'refunded' : 'partially_refunded',
        payRow.id,
        tenantId,
      ]
    );

    const { rows: updatedOrder } = await client.query(
      `UPDATE orders
       SET payment_status = $1, updated_at = NOW()
       WHERE id = $2 AND tenant_id = $3
       RETURNING *`,
      [nextPaymentStatus, order.id, tenantId]
    );

    await recordPaymentAttempt(client, {
      tenantId,
      paymentId: payRow.id,
      orderId: payRow.order_id,
      provider: payRow.provider,
      action: 'REFUND_PAYMENT',
      status: 'SUCCESS',
      httpStatus: 201,
      sanitizedMeta: providerRefund.sanitizedMeta,
    });

    return {
      payment: formatPaymentSummary(updatedPay[0]),
      order: updatedOrder[0],
      refund: refundRows[0],
      idempotentReplay: false,
    };
  });
}
