import crypto from 'node:crypto';

const IFOOD_AUTH_URL = 'https://merchant-api.ifood.com.br/authentication/v1.0/oauth/token';
const IFOOD_API_BASE = 'https://merchant-api.ifood.com.br';

const tokenCache = new Map();

export function clearTokenCache(integrationId) {
  if (integrationId !== undefined && integrationId !== null) {
    tokenCache.delete(integrationId);
  } else {
    tokenCache.clear();
  }
}

export function verifyIfoodSignature(rawBody, signatureHeader, secret) {
  if (!secret) return true;
  if (!signatureHeader || !rawBody) return false;

  const expected = crypto
    .createHmac('sha256', String(secret))
    .update(rawBody)
    .digest('hex');

  const cleanSig = String(signatureHeader).replace(/^sha256=/i, '').trim();
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(cleanSig, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

async function getAccessToken(integration, fetcher = globalThis.fetch) {
  const creds = integration.credentials_json || {};
  if (!creds.clientId || !creds.clientSecret) {
    throw new Error('Credenciais iFood (clientId / clientSecret) não configuradas.');
  }

  const cached = tokenCache.get(integration.id);
  if (cached && cached.expiresAt > Date.now() + 60_000) {
    return cached.token;
  }

  const body = new URLSearchParams({
    grantType: 'client_credentials',
    clientId: creds.clientId,
    clientSecret: creds.clientSecret,
  });

  const res = await fetcher(IFOOD_AUTH_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  if (!res.ok) {
    throw new Error(`Falha ao autenticar no iFood (HTTP ${res.status}).`);
  }
  const data = await res.json();
  const expiresInMs = Number(data.expiresIn || 10800) * 1000;
  tokenCache.set(integration.id, {
    token: data.accessToken,
    expiresAt: Date.now() + expiresInMs,
  });
  return data.accessToken;
}

export async function pollEvents(integration, fetcher = globalThis.fetch) {
  if (integration.sandbox_mode) {
    return [];
  }
  const token = await getAccessToken(integration, fetcher);
  const res = await fetcher(`${IFOOD_API_BASE}/order/v1.0/orders:polling`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 204) return [];
  if (!res.ok) {
    throw new Error(`Erro no polling iFood (HTTP ${res.status}).`);
  }
  const events = await res.json();
  return Array.isArray(events) ? events : [];
}

export async function ackEvents(integration, eventIds = [], fetcher = globalThis.fetch) {
  if (integration.sandbox_mode || eventIds.length === 0) {
    return { acknowledged: eventIds.length, sandbox: Boolean(integration.sandbox_mode) };
  }
  const token = await getAccessToken(integration, fetcher);
  const res = await fetcher(`${IFOOD_API_BASE}/order/v1.0/orders:acknowledgment`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(eventIds.map((id) => ({ id }))),
  });
  if (!res.ok) {
    throw new Error(`Falha ao enviar acknowledgment iFood (HTTP ${res.status}).`);
  }
  return { acknowledged: eventIds.length };
}

export async function getOrderDetails(integration, externalOrderId, fetcher = globalThis.fetch) {
  if (integration.sandbox_mode) {
    return null;
  }
  const token = await getAccessToken(integration, fetcher);
  const res = await fetcher(`${IFOOD_API_BASE}/order/v1.0/orders/${encodeURIComponent(externalOrderId)}`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    throw new Error(`Erro ao consultar pedido iFood ${externalOrderId} (HTTP ${res.status}).`);
  }
  return res.json();
}

export async function pushOrderStatus(integration, externalOrderId, docieStatus, fetcher = globalThis.fetch) {
  const actionMap = {
    CONFIRMADO: 'confirm',
    EM_PREPARO: 'startPreparation',
    SAIU_ENTREGA: 'dispatch',
    CANCELADO: 'requestCancellation',
  };
  const action = actionMap[docieStatus];
  if (!action) return { skipped: true };

  if (integration.sandbox_mode) {
    return { ok: true, sandbox: true, action };
  }

  const token = await getAccessToken(integration, fetcher);
  const res = await fetcher(
    `${IFOOD_API_BASE}/order/v1.0/orders/${encodeURIComponent(externalOrderId)}/${action}`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: action === 'requestCancellation' ? JSON.stringify({ reason: 'Cancelado pela loja', cancellationCode: '501' }) : undefined,
    }
  );
  if (!res.ok) {
    throw new Error(`Erro ao atualizar status no iFood (${action}, HTTP ${res.status}).`);
  }
  return { ok: true, action };
}

export async function syncItemAvailability(integration, taskPayload, fetcher = globalThis.fetch) {
  if (integration.sandbox_mode || !taskPayload?.externalItemId) {
    return {
      ok: true,
      sandbox: true,
      simulated: !taskPayload?.externalItemId,
      status: taskPayload?.available ? 'AVAILABLE' : 'UNAVAILABLE',
    };
  }

  const token = await getAccessToken(integration, fetcher);
  const merchantId = integration.merchant_id;
  if (!merchantId) {
    throw new Error('Merchant ID do iFood não configurado.');
  }

  const status = taskPayload.available ? 'AVAILABLE' : 'UNAVAILABLE';
  const res = await fetcher(
    `${IFOOD_API_BASE}/catalog/v2.0/merchants/${encodeURIComponent(merchantId)}/items/status`,
    {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        itemId: taskPayload.externalItemId,
        status,
      }),
    }
  );

  if (!res.ok) {
    throw new Error(`Falha ao sincronizar item no iFood Catalog v2 (HTTP ${res.status}).`);
  }
  return { ok: true, status };
}
