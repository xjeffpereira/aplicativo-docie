import crypto from 'node:crypto';
import { addMoney, roundMoney, subMoney } from '../../utils/decimal.js';
import { sanitizeErrorMessage, sanitizeGatewayObject } from './paymentProvider.js';

const MP_API_BASE = 'https://api.mercadopago.com';
const DEFAULT_TIMEOUT_MS = 10000;

function parseXSignature(headerValue) {
  const raw = String(headerValue || '').trim();
  if (!raw) return { ts: '', v1: '' };
  const result = { ts: '', v1: '' };
  for (const part of raw.split(',')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim().toLowerCase();
    const val = part.slice(eq + 1).trim();
    if (key === 'ts') result.ts = val;
    if (key === 'v1') result.v1 = val.toLowerCase();
  }
  return result;
}

function timingSafeEqualHex(hexA, hexB) {
  if (!hexA || !hexB || !/^[a-f0-9]+$/i.test(hexA) || !/^[a-f0-9]+$/i.test(hexB)) {
    return false;
  }
  const bufA = Buffer.from(hexA.toLowerCase(), 'utf8');
  const bufB = Buffer.from(hexB.toLowerCase(), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Verify Mercado Pago webhook x-signature using the official manifest HMAC-SHA256 template:
 * id:[data.id];request-id:[x-request-id];ts:[ts];
 */
export function verifyMercadoPagoSignature({
  xSignature,
  xRequestId,
  dataId,
  webhookSecret,
  toleranceSeconds = 300,
  nowSeconds = Math.floor(Date.now() / 1000),
  requireDataId = true,
  requireRequestId = true,
} = {}) {
  const secret = String(webhookSecret || '').trim();
  if (!secret) {
    return { valid: false, reason: 'missing_webhook_secret' };
  }

  const cleanDataId =
    dataId !== undefined && dataId !== null ? String(dataId).trim() : '';
  const cleanRequestId =
    xRequestId !== undefined && xRequestId !== null ? String(xRequestId).trim() : '';

  if (requireDataId && !cleanDataId) {
    return { valid: false, reason: 'missing_data_id' };
  }
  if (requireRequestId && !cleanRequestId) {
    return { valid: false, reason: 'missing_request_id' };
  }

  const { ts, v1 } = parseXSignature(xSignature);
  if (!ts || !v1) {
    return { valid: false, reason: 'missing_signature_parts' };
  }

  const parsedTs = Number(ts);
  if (!Number.isFinite(parsedTs) || parsedTs <= 0) {
    return { valid: false, reason: 'invalid_timestamp' };
  }

  const tsSeconds = parsedTs > 1e12 ? Math.floor(parsedTs / 1000) : Math.floor(parsedTs);
  if (Number(toleranceSeconds) > 0 && Math.abs(nowSeconds - tsSeconds) > Number(toleranceSeconds)) {
    return { valid: false, reason: 'expired_timestamp' };
  }

  const segments = [];
  if (cleanDataId !== '') {
    segments.push(`id:${cleanDataId.toLowerCase()}`);
  }
  if (cleanRequestId !== '') {
    segments.push(`request-id:${cleanRequestId}`);
  }
  segments.push(`ts:${ts}`);

  const manifest = `${segments.join(';')};`;
  const expected = crypto.createHmac('sha256', secret).update(manifest).digest('hex');

  if (!timingSafeEqualHex(v1, expected)) {
    return { valid: false, reason: 'signature_mismatch' };
  }

  return { valid: true, reason: null, ts };
}

export function mapMercadoPagoStatus(mpStatus, mpStatusDetail = '', amount = 0, refundedAmount = 0) {
  const status = String(mpStatus || '').trim().toLowerCase();
  const detail = String(mpStatusDetail || '').trim().toLowerCase();
  const total = roundMoney(amount);
  const refunded = roundMoney(refundedAmount);

  if (status === 'approved') {
    if (refunded > 0 && total > 0 && refunded < total) {
      return 'ESTORNADO_PARCIAL';
    }
    if (refunded > 0 && total > 0 && refunded >= total) {
      return 'ESTORNADO';
    }
    return 'APROVADO';
  }
  if (status === 'pending' || status === 'in_process' || status === 'authorized' || status === 'in_mediation') {
    return 'AGUARDANDO_PAGAMENTO';
  }
  if (status === 'rejected') {
    return 'RECUSADO';
  }
  if (status === 'cancelled') {
    return detail === 'expired' ? 'EXPIRADO' : 'CANCELADO';
  }
  if (status === 'refunded' || status === 'charged_back') {
    if (refunded > 0 && total > 0 && refunded < total) {
      return 'ESTORNADO_PARCIAL';
    }
    return 'ESTORNADO';
  }
  return 'AGUARDANDO_PAGAMENTO';
}

function buildPreferencePayload({
  order,
  items = [],
  internalReference,
  appPublicUrl,
  notificationUrl,
  pixEnabled = true,
  cardEnabled = true,
  expirationMinutes = 30,
  now = new Date(),
}) {
  const total = roundMoney(order.total);
  const discountAmount = roundMoney(order.discount_amount || 0);
  const deliveryFee = roundMoney(order.delivery_fee || 0);

  let mpItems = [];
  const itemLinesSum = items.reduce(
    (sum, line) => addMoney(sum, roundMoney(line.line_total ?? Number(line.unit_price_snapshot) * Number(line.quantity))),
    0
  );

  // Consolidate into one verified item line whenever coupons alter total so MP preference total matches order.total to the cent
  if (items.length === 0 || discountAmount > 0 || roundMoney(addMoney(itemLinesSum, deliveryFee)) !== total) {
    mpItems = [
      {
        id: order.order_code,
        title: `Pedido ${order.order_code}`,
        quantity: 1,
        currency_id: 'BRL',
        unit_price: total,
      },
    ];
  } else {
    mpItems = items.map((line, idx) => ({
      id: String(line.menu_item_id || idx + 1),
      title: String(line.item_name_snapshot || 'Item Dociê').slice(0, 120),
      quantity: Math.max(1, Number(line.quantity || 1)),
      currency_id: 'BRL',
      unit_price: roundMoney(line.unit_price_snapshot),
    }));
    if (deliveryFee > 0) {
      mpItems.push({
        id: 'DELIVERY_FEE',
        title: order.neighborhood_snapshot
          ? `Entrega (${String(order.neighborhood_snapshot).slice(0, 60)})`
          : 'Taxa de entrega',
        quantity: 1,
        currency_id: 'BRL',
        unit_price: deliveryFee,
      });
    }
  }

  const excludedTypes = [{ id: 'ticket' }];
  if (!pixEnabled) {
    excludedTypes.push({ id: 'bank_transfer' });
  }
  if (!cardEnabled) {
    excludedTypes.push({ id: 'credit_card' }, { id: 'debit_card' }, { id: 'prepaid_card' });
  }

  const baseAppUrl = String(appPublicUrl || 'http://localhost:5173').replace(/\/+$/, '');
  const encodedOrderCode = encodeURIComponent(order.order_code);
  const backUrls = {
    success: `${baseAppUrl}/#/track?order=${encodedOrderCode}&checkout_return=success`,
    pending: `${baseAppUrl}/#/track?order=${encodedOrderCode}&checkout_return=pending`,
    failure: `${baseAppUrl}/#/track?order=${encodedOrderCode}&checkout_return=failure`,
  };

  const mins = Math.min(1440, Math.max(5, Number(expirationMinutes) || 30));
  const fromDate = new Date(now.getTime());
  const toDate = new Date(now.getTime() + mins * 60 * 1000);

  const payload = {
    items: mpItems,
    external_reference: internalReference,
    statement_descriptor: 'DOCIE WEB',
    back_urls: backUrls,
    expires: true,
    expiration_date_from: fromDate.toISOString(),
    expiration_date_to: toDate.toISOString(),
    payment_methods: {
      excluded_payment_types: excludedTypes,
    },
    metadata: {
      order_code: order.order_code,
      tenant_id: Number(order.tenant_id || 1),
      fulfillment_type: order.fulfillment_type || 'DELIVERY',
    },
  };

  if (/^https:\/\//i.test(backUrls.success)) {
    payload.auto_return = 'approved';
  }
  if (notificationUrl && /^https?:\/\//i.test(notificationUrl)) {
    payload.notification_url = notificationUrl;
  }

  return { payload, expiresAt: toDate.toISOString() };
}

async function mpRequestJson(url, options = {}, fetcher = globalThis.fetch) {
  const res = await fetcher(url, {
    ...options,
    signal: options.signal || AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
  });
  const text = await res.text();
  let json = {};
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = { raw: text.slice(0, 300) };
    }
  }
  if (!res.ok) {
    const rawProviderMsg = json?.message || json?.error || `HTTP ${res.status}`;
    const friendlyMessage =
      res.status >= 400 && res.status < 500
        ? 'O gateway de pagamento recusou a solicitação. Verifique os dados ou tente novamente.'
        : 'Serviço de pagamento temporariamente indisponível. Tente novamente em instantes.';
    const err = new Error(friendlyMessage);
    err.status = res.status >= 400 && res.status < 500 ? 400 : 502;
    err.code = 'PAYMENT_PROVIDER_ERROR';
    err.providerHttpStatus = res.status;
    err.providerMessage = sanitizeErrorMessage(rawProviderMsg, `HTTP ${res.status}`);
    err.providerDetails = sanitizeGatewayObject(json);
    throw err;
  }
  return json;
}

export function createMercadoPagoProvider(config = {}) {
  const isProduction = Boolean(config.isProduction);
  const accessToken = String(config.mpAccessToken || '').trim();
  const webhookSecret = String(config.mpWebhookSecret || '').trim();
  const defaultSandbox = config.mpSandboxMode !== undefined ? Boolean(config.mpSandboxMode) : !isProduction;
  const toleranceSeconds =
    config.paymentWebhookToleranceSeconds !== undefined
      ? Number(config.paymentWebhookToleranceSeconds)
      : 300;

  function assertSandboxAllowed(requestedSandbox) {
    if (!requestedSandbox && !isProduction) {
      const err = new Error(
        'Modo de produção do gateway de pagamento não é permitido em ambiente de desenvolvimento.'
      );
      err.status = 400;
      err.code = 'GATEWAY_PROD_FORBIDDEN_IN_DEV';
      throw err;
    }
  }

  function assertAccessToken() {
    if (!accessToken) {
      const err = new Error(
        'Credenciais de acesso do gateway (MP_ACCESS_TOKEN) não configuradas no backend.'
      );
      err.status = 503;
      err.code = 'PAYMENT_PROVIDER_NOT_CONFIGURED';
      throw err;
    }
  }

  return {
    provider: 'MERCADO_PAGO',

    assertSandboxAllowed,

    buildPreferencePayload(params) {
      return buildPreferencePayload({
        ...params,
        appPublicUrl: params.appPublicUrl || config.appPublicUrl,
        notificationUrl: params.notificationUrl ?? config.mpNotificationUrl,
      });
    },

    async createCheckoutSession(
      {
        order,
        items = [],
        internalReference,
        sandboxMode = defaultSandbox,
        pixEnabled = true,
        cardEnabled = true,
        expirationMinutes = 30,
        idempotencyKey,
      },
      fetcher = globalThis.fetch
    ) {
      assertSandboxAllowed(Boolean(sandboxMode));
      assertAccessToken();

      const { payload, expiresAt } = buildPreferencePayload({
        order,
        items,
        internalReference,
        appPublicUrl: config.appPublicUrl,
        notificationUrl: config.mpNotificationUrl,
        pixEnabled,
        cardEnabled,
        expirationMinutes,
      });

      const headers = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      };
      if (idempotencyKey) {
        headers['X-Idempotency-Key'] = String(idempotencyKey);
      }

      const data = await mpRequestJson(
        `${MP_API_BASE}/checkout/preferences`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
        },
        fetcher
      );

      const useSandboxUrl = Boolean(sandboxMode);
      const checkoutUrl = useSandboxUrl
        ? data.sandbox_init_point || data.init_point
        : data.init_point;

      if (!data?.id || !checkoutUrl) {
        const err = new Error('Resposta inválida do Mercado Pago ao criar preferência de checkout.');
        err.status = 502;
        err.code = 'PAYMENT_PROVIDER_INVALID_RESPONSE';
        throw err;
      }

      return {
        providerPreferenceId: String(data.id),
        checkoutUrl: String(checkoutUrl),
        expiresAt,
        sanitizedMeta: sanitizeGatewayObject({
          preference_id: data.id,
          external_reference: internalReference,
          sandbox_mode: useSandboxUrl,
          expiration_date_to: expiresAt,
        }),
      };
    },

    async getPaymentStatus(providerPaymentId, fetcher = globalThis.fetch) {
      assertAccessToken();
      const data = await mpRequestJson(
        `${MP_API_BASE}/v1/payments/${encodeURIComponent(String(providerPaymentId))}`,
        {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        },
        fetcher
      );

      const amount = roundMoney(data.transaction_amount ?? 0);
      const refundedAmount = roundMoney(data.transaction_amount_refunded ?? 0);
      const collectorFees = Array.isArray(data.fee_details)
        ? data.fee_details
            .filter((f) => !f.fee_payer || f.fee_payer === 'collector')
            .reduce((sum, f) => addMoney(sum, roundMoney(f.amount || 0)), 0)
        : null;
      const netFromProvider = data.transaction_details?.net_received_amount;
      const feeAmount = collectorFees !== null ? collectorFees : null;
      const netAmount =
        netFromProvider !== undefined && netFromProvider !== null
          ? roundMoney(netFromProvider)
          : feeAmount !== null
          ? Math.max(0, subMoney(amount, feeAmount))
          : null;

      const status = mapMercadoPagoStatus(data.status, data.status_detail, amount, refundedAmount);

      return {
        providerPaymentId: String(data.id || providerPaymentId),
        externalReference: data.external_reference ? String(data.external_reference) : null,
        status,
        providerStatus: data.status ? String(data.status) : null,
        providerStatusDetail: data.status_detail ? String(data.status_detail) : null,
        paymentMethodType: data.payment_type_id ? String(data.payment_type_id) : null,
        paymentMethodId: data.payment_method_id ? String(data.payment_method_id) : null,
        amount,
        refundedAmount,
        feeAmount,
        netAmount,
        paidAt: data.date_approved ? new Date(data.date_approved).toISOString() : null,
        providerUpdatedAt: data.date_last_updated
          ? new Date(data.date_last_updated).toISOString()
          : data.date_created
          ? new Date(data.date_created).toISOString()
          : null,
        sanitizedMeta: sanitizeGatewayObject({
          id: data.id,
          status: data.status,
          status_detail: data.status_detail,
          payment_type_id: data.payment_type_id,
          payment_method_id: data.payment_method_id,
          transaction_amount: data.transaction_amount,
          transaction_amount_refunded: data.transaction_amount_refunded,
          external_reference: data.external_reference,
          date_approved: data.date_approved,
          date_last_updated: data.date_last_updated,
        }),
      };
    },

    async cancelPayment(providerPaymentId, { idempotencyKey } = {}, fetcher = globalThis.fetch) {
      assertAccessToken();
      const headers = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      };
      if (idempotencyKey) {
        headers['X-Idempotency-Key'] = String(idempotencyKey);
      }

      const data = await mpRequestJson(
        `${MP_API_BASE}/v1/payments/${encodeURIComponent(String(providerPaymentId))}`,
        {
          method: 'PUT',
          headers,
          body: JSON.stringify({ status: 'cancelled' }),
        },
        fetcher
      );

      return {
        providerPaymentId: String(data.id || providerPaymentId),
        status: mapMercadoPagoStatus(data.status || 'cancelled', data.status_detail),
        providerStatus: data.status || 'cancelled',
        providerStatusDetail: data.status_detail || null,
        sanitizedMeta: sanitizeGatewayObject({
          id: data.id,
          status: data.status,
          status_detail: data.status_detail,
        }),
      };
    },

    async refundPayment(providerPaymentId, { amount, idempotencyKey } = {}, fetcher = globalThis.fetch) {
      assertAccessToken();
      const headers = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      };
      if (idempotencyKey) {
        headers['X-Idempotency-Key'] = String(idempotencyKey);
      }

      const body = amount !== undefined && amount !== null ? { amount: roundMoney(amount) } : {};

      const data = await mpRequestJson(
        `${MP_API_BASE}/v1/payments/${encodeURIComponent(String(providerPaymentId))}/refunds`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        },
        fetcher
      );

      return {
        providerRefundId: data?.id ? String(data.id) : null,
        amount: data?.amount !== undefined ? roundMoney(data.amount) : amount ? roundMoney(amount) : null,
        status: data?.status ? String(data.status).toUpperCase() : 'APPROVED',
        sanitizedMeta: sanitizeGatewayObject({
          id: data?.id,
          payment_id: data?.payment_id,
          amount: data?.amount,
          status: data?.status,
          refund_mode: data?.refund_mode,
        }),
      };
    },

    parseWebhookNotification({ headers = {}, query = {}, body = {} } = {}) {
      const normalizedHeaders = {};
      for (const [k, v] of Object.entries(headers || {})) {
        normalizedHeaders[String(k).toLowerCase()] = v;
      }

      const rawTopic = query?.topic || query?.type || body?.type || '';
      const action = body?.action ? String(body.action).trim() : '';
      const topic = String(rawTopic || (action.startsWith('payment') ? 'payment' : '')).trim().toLowerCase();
      const dataId =
        query?.['data.id'] ??
        body?.data?.id ??
        (topic === 'payment' ? query?.id : undefined) ??
        null;
      const externalEventId = body?.id ? String(body.id) : null;
      const requestId = normalizedHeaders['x-request-id']
        ? String(normalizedHeaders['x-request-id'])
        : null;
      const xSignature = normalizedHeaders['x-signature']
        ? String(normalizedHeaders['x-signature'])
        : '';

      return {
        topic,
        action,
        resourceId: dataId !== null && dataId !== undefined ? String(dataId).trim() : null,
        externalEventId,
        requestId,
        xSignature,
        liveMode: body?.live_mode !== undefined ? Boolean(body.live_mode) : null,
        sanitizedPayload: sanitizeGatewayObject({
          id: externalEventId,
          topic,
          action,
          data_id: dataId,
          live_mode: body?.live_mode,
          date_created: body?.date_created,
        }),
      };
    },

    verifyWebhookSignature({ xSignature, xRequestId, dataId, nowSeconds, requireDataId, requireRequestId }) {
      return verifyMercadoPagoSignature({
        xSignature,
        xRequestId,
        dataId,
        webhookSecret,
        toleranceSeconds,
        nowSeconds,
        requireDataId,
        requireRequestId,
      });
    },
  };
}
