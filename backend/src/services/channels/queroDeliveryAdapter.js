const QUERO_API_BASE = 'https://api.quero.io';

function buildHeaders(integration) {
  const creds = integration.credentials_json || {};
  if (!creds.apiToken) {
    throw new Error('Token da API Quero Delivery não configurado.');
  }
  return {
    Authorization: `Basic ${creds.apiToken}`,
    'Content-Type': 'application/json',
  };
}

export async function pollEvents(integration, fetcher = globalThis.fetch) {
  if (integration.sandbox_mode) {
    return [];
  }
  const headers = buildHeaders(integration);
  const placeId = integration.merchant_id ? `?placeId=${encodeURIComponent(integration.merchant_id)}` : '';
  const res = await fetcher(`${QUERO_API_BASE}/orders/events:polling${placeId}`, {
    method: 'GET',
    headers,
  });
  if (res.status === 204) return [];
  if (!res.ok) {
    throw new Error(`Erro no polling Quero Delivery (HTTP ${res.status}).`);
  }
  const data = await res.json();
  return Array.isArray(data) ? data : data.events || [];
}

export async function ackEvents(integration, eventIds = [], fetcher = globalThis.fetch) {
  if (integration.sandbox_mode || eventIds.length === 0) {
    return { acknowledged: eventIds.length, sandbox: Boolean(integration.sandbox_mode) };
  }
  const headers = buildHeaders(integration);
  const res = await fetcher(`${QUERO_API_BASE}/orders/events/acknowledgment`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ eventIds }),
  });
  if (!res.ok) {
    throw new Error(`Falha ao enviar acknowledgment Quero Delivery (HTTP ${res.status}).`);
  }
  return { acknowledged: eventIds.length };
}

export async function getOrderDetails(integration, externalOrderId, fetcher = globalThis.fetch) {
  if (integration.sandbox_mode) {
    return null;
  }
  const headers = buildHeaders(integration);
  const res = await fetcher(`${QUERO_API_BASE}/orders/${encodeURIComponent(externalOrderId)}`, {
    method: 'GET',
    headers,
  });
  if (!res.ok) {
    throw new Error(`Erro ao consultar pedido Quero Delivery ${externalOrderId} (HTTP ${res.status}).`);
  }
  return res.json();
}

export async function pushOrderStatus(integration, externalOrderId, docieStatus, fetcher = globalThis.fetch) {
  const endpointMap = {
    CONFIRMADO: 'confirm',
    SAIU_ENTREGA: 'dispatch',
    ENTREGUE: 'delivery-completed',
    CANCELADO: 'request-cancellation',
  };
  const action = endpointMap[docieStatus];
  if (!action) return { skipped: true };

  if (integration.sandbox_mode) {
    return { ok: true, sandbox: true, action };
  }

  const headers = buildHeaders(integration);
  const res = await fetcher(
    `${QUERO_API_BASE}/orders/${encodeURIComponent(externalOrderId)}/${action}`,
    {
      method: 'POST',
      headers,
    }
  );
  if (!res.ok) {
    throw new Error(`Erro ao atualizar status no Quero Delivery (${action}, HTTP ${res.status}).`);
  }
  return { ok: true, action };
}

export async function syncItemAvailability(integration, taskPayload, fetcher = globalThis.fetch) {
  if (integration.sandbox_mode || !taskPayload?.externalItemId) {
    return {
      ok: true,
      sandbox: true,
      simulated: !taskPayload?.externalItemId,
      active: Boolean(taskPayload?.available),
    };
  }

  const headers = buildHeaders(integration);
  const res = await fetcher(`${QUERO_API_BASE}/produto`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({
      placeId: integration.merchant_id,
      id: taskPayload.externalItemId,
      ativo: Boolean(taskPayload.available),
    }),
  });
  if (!res.ok) {
    throw new Error(`Falha ao sincronizar produto no Quero Delivery (HTTP ${res.status}).`);
  }
  return { ok: true, active: Boolean(taskPayload.available) };
}
