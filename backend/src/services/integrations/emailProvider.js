import {
  fetchWithPolicy,
  maskEmailForLog,
  recordExternalIntegrationLog,
} from './integrationCore.js';

const ORDER_STATUS_LABELS = Object.freeze({
  PENDENTE: 'Recebido (aguardando confirmação)',
  CONFIRMADO: 'Confirmado pela loja',
  EM_PREPARO: 'Em preparo',
  SAIU_ENTREGA: 'Saiu para entrega',
  ENTREGUE: 'Entregue / Retirado',
  CANCELADO: 'Cancelado',
});

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatMoneyBrl(value) {
  const num = Number(value || 0);
  if (!Number.isFinite(num)) return 'R$ 0,00';
  return `R$ ${num.toFixed(2).replace('.', ',')}`;
}

export function buildOrderEmailContent({
  eventType,
  order = {},
  storeName = 'Dociê Confeitaria',
  appPublicUrl = 'http://localhost:5173',
}) {
  const cleanStore = String(storeName || 'Dociê Confeitaria').trim();
  const baseUrl = String(appPublicUrl || 'http://localhost:5173').replace(/\/+$/, '');
  const orderCode = String(order.order_code || 'TESTE').trim();
  const trackUrl = `${baseUrl}/#/track?order=${encodeURIComponent(orderCode)}`;
  const statusLabel = ORDER_STATUS_LABELS[order.status] || order.status || 'Em acompanhamento';
  const totalFormatted = formatMoneyBrl(order.total);

  if (eventType === 'TEST_EMAIL') {
    const subject = `[${cleanStore}] Teste de e-mail transacional`;
    const text = `Configuração do Resend validada para ${cleanStore}. Acompanhe pedidos em ${baseUrl}.`;
    const html = `
      <div style="font-family: sans-serif; line-height: 1.5; color: #2d2522; max-width: 520px;">
        <h2 style="margin-bottom: 8px;">${escapeHtml(cleanStore)}</h2>
        <p>Este é um e-mail de teste da integração transacional via Resend.</p>
        <p style="font-size: 13px; color: #6e635f;">URL pública configurada: ${escapeHtml(baseUrl)}</p>
      </div>
    `.trim();
    return { subject, html, text };
  }

  let headline = `Atualização do pedido ${orderCode}`;
  let subject = `[${cleanStore}] Pedido ${orderCode} — ${statusLabel}`;

  if (eventType === 'ORDER_CREATED') {
    headline = `Recebemos o seu pedido ${orderCode}!`;
    subject = `[${cleanStore}] Pedido ${orderCode} recebido (${totalFormatted})`;
  } else if (eventType === 'PAYMENT_APPROVED') {
    headline = `Pagamento confirmado para o pedido ${orderCode}!`;
    subject = `[${cleanStore}] Pagamento confirmado — Pedido ${orderCode}`;
  } else if (eventType === 'ORDER_STATUS_UPDATED') {
    headline = `Seu pedido ${orderCode} agora está: ${statusLabel}`;
  }

  const text = [
    headline,
    `Estabelecimento: ${cleanStore}`,
    `Status atual: ${statusLabel}`,
    order.total !== undefined ? `Total: ${totalFormatted}` : null,
    `Acompanhe seu pedido: ${trackUrl}`,
  ]
    .filter(Boolean)
    .join('\n');

  const html = `
    <div style="font-family: sans-serif; line-height: 1.55; color: #2d2522; max-width: 540px;">
      <p style="font-size: 13px; color: #7a6b65; margin: 0 0 4px;">${escapeHtml(cleanStore)}</p>
      <h2 style="margin: 0 0 12px; font-size: 20px;">${escapeHtml(headline)}</h2>
      <p style="margin: 0 0 8px;"><strong>Status do pedido:</strong> ${escapeHtml(statusLabel)}</p>
      ${
        order.total !== undefined
          ? `<p style="margin: 0 0 16px;"><strong>Valor total:</strong> ${escapeHtml(totalFormatted)}</p>`
          : ''
      }
      <p style="margin: 0 0 18px;">
        <a href="${escapeHtml(trackUrl)}" style="display: inline-block; padding: 10px 18px; background: #5b2333; color: #ffffff; text-decoration: none; border-radius: 8px; font-weight: 600;">
          Acompanhar pedido
        </a>
      </p>
      <p style="font-size: 12px; color: #7a6b65;">Caso o botão não funcione, acesse: ${escapeHtml(trackUrl)}</p>
    </div>
  `.trim();

  return { subject, html, text };
}

async function checkResendQuotaAvailable(db, config = {}) {
  const dailyLimit = Math.max(1, Number(config.resendDailyQuotaLimit || 100));
  const monthlyLimit = Math.max(1, Number(config.resendMonthlyQuotaLimit || 3000));
  if (!db?.query) {
    return { allowed: true, dailyUsed: 0, monthlyUsed: 0, dailyLimit, monthlyLimit };
  }
  try {
    const { rows } = await db.query(
      `SELECT
         COUNT(*) FILTER (
           WHERE status = 'SUCCESS'
             AND created_at >= date_trunc('day', NOW() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
         )::int AS daily_used,
         COUNT(*) FILTER (
           WHERE status = 'SUCCESS'
             AND created_at >= date_trunc('month', NOW() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
         )::int AS monthly_used
       FROM external_integration_logs
       WHERE provider = 'RESEND'`
    );
    const dailyUsed = Number(rows[0]?.daily_used || 0);
    const monthlyUsed = Number(rows[0]?.monthly_used || 0);
    return {
      allowed: dailyUsed < dailyLimit && monthlyUsed < monthlyLimit,
      dailyUsed,
      monthlyUsed,
      dailyLimit,
      monthlyLimit,
    };
  } catch {
    return { allowed: true, dailyUsed: 0, monthlyUsed: 0, dailyLimit, monthlyLimit };
  }
}

export async function sendTransactionalEmail(
  db,
  {
    tenantId = 1,
    to,
    subject,
    html,
    text,
    idempotencyKey = null,
    templateType = 'GENERIC',
    orderCode = null,
  } = {},
  { config = {}, fetcher = globalThis.fetch } = {}
) {
  const cleanTo = String(to || '').trim().toLowerCase();
  const maskedTo = cleanTo ? maskEmailForLog(cleanTo) : null;

  if (
    (config.emailProvider && config.emailProvider !== 'RESEND') ||
    !config.resendApiKey ||
    !config.emailFrom
  ) {
    await recordExternalIntegrationLog(db, {
      tenantId,
      provider: 'RESEND',
      operation: templateType,
      status: 'SKIPPED_UNCONFIGURED',
      meta: { templateType, orderCode, recipientMasked: maskedTo },
    });
    return { sent: false, skipped: true, reason: 'unconfigured' };
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanTo) || cleanTo.length > 160) {
    return { sent: false, skipped: true, reason: 'invalid_recipient' };
  }

  const quota = await checkResendQuotaAvailable(db, config);
  if (!quota.allowed) {
    await recordExternalIntegrationLog(db, {
      tenantId,
      provider: 'RESEND',
      operation: templateType,
      status: 'QUOTA_BLOCKED',
      httpStatus: 429,
      errorCode: 'RESEND_QUOTA_EXCEEDED',
      meta: {
        templateType,
        orderCode,
        dailyUsed: quota.dailyUsed,
        dailyLimit: quota.dailyLimit,
        monthlyUsed: quota.monthlyUsed,
        monthlyLimit: quota.monthlyLimit,
      },
    });
    return { sent: false, skipped: true, reason: 'quota_exceeded' };
  }

  const headers = {
    Authorization: `Bearer ${config.resendApiKey}`,
    'Content-Type': 'application/json',
  };
  if (idempotencyKey) {
    headers['Idempotency-Key'] = String(idempotencyKey).slice(0, 256);
  }

  const body = {
    from: config.emailFrom,
    to: [cleanTo],
    ...(config.emailReplyTo ? { reply_to: config.emailReplyTo } : {}),
    subject: String(subject || '').slice(0, 240),
    html,
    text,
  };

  try {
    const res = await fetchWithPolicy(
      'https://api.resend.com/emails',
      {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      },
      {
        provider: 'RESEND',
        timeoutMs: Math.max(5000, config.externalHttpTimeoutMs || 8000),
        // Only retry POST /emails when an Idempotency-Key protects against duplicate delivery
        maxRetries: idempotencyKey ? config.externalHttpMaxRetries ?? 1 : 0,
        fetcher,
      }
    );

    if (!res.ok) {
      await recordExternalIntegrationLog(db, {
        tenantId,
        provider: 'RESEND',
        operation: templateType,
        status: res.status === 429 ? 'QUOTA_BLOCKED' : 'FAILED',
        httpStatus: res.status,
        durationMs: res.durationMs,
        errorCode: res.json?.name || `RESEND_HTTP_${res.status}`,
        meta: { templateType, orderCode, recipientMasked: maskedTo },
      });
      return {
        sent: false,
        skipped: false,
        reason: res.status === 429 ? 'quota_exceeded' : 'provider_error',
      };
    }

    const messageId = res.json?.id ? String(res.json.id) : null;
    await recordExternalIntegrationLog(db, {
      tenantId,
      provider: 'RESEND',
      operation: templateType,
      status: 'SUCCESS',
      httpStatus: res.status,
      durationMs: res.durationMs,
      meta: { templateType, orderCode, recipientMasked: maskedTo, messageId },
    });

    return { sent: true, skipped: false, messageId };
  } catch (err) {
    await recordExternalIntegrationLog(db, {
      tenantId,
      provider: 'RESEND',
      operation: templateType,
      status: err.code === 'CIRCUIT_OPEN' ? 'CIRCUIT_OPEN' : 'FAILED',
      httpStatus: err.httpStatus || 502,
      durationMs: err.durationMs || 0,
      errorCode: err.code || 'RESEND_FAILED',
      meta: { templateType, orderCode, recipientMasked: maskedTo },
    });
    return { sent: false, skipped: false, reason: 'provider_error' };
  }
}

export async function notifyOrderLifecycleEmail(
  db,
  { eventType, order, tenantId = 1 } = {},
  { config = {}, fetcher = globalThis.fetch } = {}
) {
  if (!order?.customer_email) {
    return { sent: false, skipped: true, reason: 'no_customer_email' };
  }

  let storeName = 'Dociê Confeitaria';
  try {
    if (db?.query) {
      const { rows } = await db.query(
        `SELECT store_name FROM store_settings WHERE tenant_id = $1 LIMIT 1`,
        [tenantId]
      );
      if (rows[0]?.store_name) {
        storeName = rows[0].store_name;
      }
    }
  } catch {
    // Fallback cleanly to default store name
  }

  const content = buildOrderEmailContent({
    eventType,
    order,
    storeName,
    appPublicUrl: config.appPublicUrl,
  });

  const idempotencyKey = `docie-mail-${tenantId}-${eventType}-${order.order_code}-${
    order.status || ''
  }-${order.payment_status || ''}`.slice(0, 200);

  return sendTransactionalEmail(
    db,
    {
      tenantId,
      to: order.customer_email,
      subject: content.subject,
      html: content.html,
      text: content.text,
      idempotencyKey,
      templateType: eventType,
      orderCode: order.order_code,
    },
    { config, fetcher }
  ).catch(() => ({ sent: false, skipped: false, reason: 'unexpected_error' }));
}

export function dispatchOrderLifecycleEmail(db, payload = {}, options = {}) {
  const task = notifyOrderLifecycleEmail(db, payload, options).catch(() => ({
    sent: false,
    skipped: false,
    reason: 'unexpected_error',
  }));
  const shouldAwait = Boolean(options.awaitNotifications || options.config?.awaitNotifications);
  if (shouldAwait) {
    return task;
  }
  return Promise.resolve({ queued: true });
}
