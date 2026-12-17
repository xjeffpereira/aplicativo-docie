const API_BASE = (import.meta.env.VITE_API_URL || '/api').replace(/\/+$/, '');
const API_ORIGIN = /^https?:\/\//i.test(API_BASE) ? new URL(API_BASE).origin : '';

export function getApiOrigin() {
  if (API_ORIGIN) return API_ORIGIN;
  return typeof window !== 'undefined' ? window.location.origin : '';
}

export function resolveAssetUrl(url) {
  if (!url) return '';
  if (/^(https?:|data:|blob:)/i.test(url)) return url;
  if (url.startsWith('/') && API_ORIGIN) return `${API_ORIGIN}${url}`;
  return url;
}

export function getAdminToken() {
  return localStorage.getItem('docie_admin_token') || '';
}

export function setAdminToken(token) {
  if (token) {
    localStorage.setItem('docie_admin_token', token);
  } else {
    localStorage.removeItem('docie_admin_token');
  }
}

async function request(path, options = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };

  if (options.auth) {
    const token = getAdminToken();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
  }

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 12000);

  let res;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method: options.method || 'GET',
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new Error('Tempo esgotado ao conectar com a API (porta 3001). Verifique se o backend está em execução.');
    }
    throw new Error('Não foi possível conectar ao servidor da API. Verifique se o backend está ativo.');
  } finally {
    window.clearTimeout(timeoutId);
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Erro HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function buildPeriodQuery(params = {}) {
  const qs = new URLSearchParams();
  if (params?.preset) qs.set('preset', String(params.preset));
  if (params?.from) qs.set('from', String(params.from));
  if (params?.to) qs.set('to', String(params.to));
  if (params?.hours) qs.set('hours', String(params.hours));
  if (params?.type) qs.set('type', String(params.type));
  return qs.toString();
}

export const api = {
  // Public
  getPublicStoreProfile: () => request('/store-profile'),
  login: (email, password) => request('/auth/login', { method: 'POST', body: { email, password } }),
  logout: () => request('/auth/logout', { method: 'POST', auth: true }),
  getMe: () => request('/auth/me', { auth: true }),
  getPublicMenu: (params = {}) => {
    const qs = new URLSearchParams();
    if (params.category) qs.set('category', params.category);
    if (params.search) qs.set('search', params.search);
    const query = qs.toString();
    return request(`/menu${query ? `?${query}` : ''}`);
  },
  getPublicCategories: () => request('/categories'),
  getPublicServiceAreas: () => request('/service-areas'),
  validateCoupon: (code, subtotal) =>
    request('/coupons/validate', { method: 'POST', body: { code, subtotal } }),
  quoteOrder: (payload) => request('/orders/quote', { method: 'POST', body: payload }),
  createOrder: (payload, options = {}) =>
    request('/orders', {
      method: 'POST',
      body: payload,
      headers: options.idempotencyKey ? { 'Idempotency-Key': options.idempotencyKey } : undefined,
    }),
  getPublicPaymentConfig: () => request('/payment-config'),
  createPublicPaymentSession: (orderCode, payload = {}, options = {}) =>
    request(`/orders/${encodeURIComponent(orderCode)}/payment-session`, {
      method: 'POST',
      body: payload,
      headers: options.idempotencyKey ? { 'Idempotency-Key': options.idempotencyKey } : undefined,
    }),
  trackOrder: (orderCode) => request(`/orders/track/${encodeURIComponent(orderCode)}`),
  lookupCep: (cep) => request(`/lookup/cep/${encodeURIComponent(cep)}`),
  getLocationStates: () => request('/locations/states'),
  getMunicipalitiesByUf: (uf) =>
    request(`/locations/states/${encodeURIComponent(uf)}/municipalities`),

  // Admin
  getDashboard: (params = {}) => {
    const query = buildPeriodQuery(params);
    return request(`/admin/dashboard${query ? `?${query}` : ''}`, { auth: true });
  },
  getSalesReport: (params = {}) => {
    const query = buildPeriodQuery(params);
    return request(`/admin/reports/sales${query ? `?${query}` : ''}`, { auth: true });
  },
  getProductsReport: (params = {}) => {
    const query = buildPeriodQuery(params);
    return request(`/admin/reports/products${query ? `?${query}` : ''}`, { auth: true });
  },
  getStockReport: (params = {}) => {
    const query = buildPeriodQuery(params);
    return request(`/admin/reports/stock${query ? `?${query}` : ''}`, { auth: true });
  },
  exportReportCsv: async (type = 'sales', params = {}) => {
    const query = buildPeriodQuery({ ...params, type });
    const headers = {};
    const token = getAdminToken();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 20000);
    let res;
    try {
      res = await fetch(`${API_BASE}/admin/reports/export?${query}`, {
        method: 'GET',
        headers,
        credentials: 'include',
        signal: controller.signal,
      });
    } catch (err) {
      if (err.name === 'AbortError') {
        throw new Error('Tempo esgotado ao gerar arquivo CSV. Tente filtrar um período menor.');
      }
      throw new Error('Não foi possível baixar o arquivo CSV.');
    } finally {
      window.clearTimeout(timeoutId);
    }
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      const err = new Error(data.error || `Erro HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    const blob = await res.blob();
    const disposition = res.headers.get('content-disposition') || '';
    const match = /filename="([^"]+)"/i.exec(disposition);
    const filename = match?.[1] || `relatorio-${type}.csv`;
    const objectUrl = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => window.URL.revokeObjectURL(objectUrl), 1000);
    return { filename };
  },
  getObservability: (params = {}) => {
    const query = buildPeriodQuery(params);
    return request(`/admin/observability${query ? `?${query}` : ''}`, { auth: true });
  },
  getOrders: (params) => {
    if (typeof params === 'string') {
      return request(`/admin/orders${params ? `?status=${encodeURIComponent(params)}` : ''}`, { auth: true });
    }
    const qs = new URLSearchParams();
    if (params?.status) qs.set('status', params.status);
    if (params?.fulfillmentType) qs.set('fulfillmentType', params.fulfillmentType);
    if (params?.search) qs.set('search', params.search);
    const query = qs.toString();
    return request(`/admin/orders${query ? `?${query}` : ''}`, { auth: true });
  },
  getOrderDetail: (id) => request(`/admin/orders/${id}`, { auth: true }),
  getOrderHistory: (id) => request(`/admin/orders/${id}/history`, { auth: true }),
  updateOrderStatus: (id, status, reason) =>
    request(`/admin/orders/${id}/status`, {
      method: 'PATCH',
      auth: true,
      body: { status, ...(reason ? { reason } : {}) },
    }),
  cancelOrder: (id, reason) =>
    request(`/admin/orders/${id}/cancel`, {
      method: 'POST',
      auth: true,
      body: reason ? { reason } : {},
    }),

  getStock: () => request('/admin/stock', { auth: true }),
  getStockAlerts: () => request('/admin/stock/alerts', { auth: true }),
  getStockMovements: (params = {}) => {
    const qs = new URLSearchParams();
    if (params.stockItemId) qs.set('stockItemId', String(params.stockItemId));
    if (params.movementType) qs.set('movementType', params.movementType);
    const query = qs.toString();
    return request(`/admin/stock/movements${query ? `?${query}` : ''}`, { auth: true });
  },
  getStockItemMovements: (id) => request(`/admin/stock/${id}/movements`, { auth: true }),
  createStockItem: (payload) => request('/admin/stock', { method: 'POST', auth: true, body: payload }),
  updateStockItem: (id, payload) =>
    request(`/admin/stock/${id}`, { method: 'PUT', auth: true, body: payload }),
  deleteStockItem: (id) => request(`/admin/stock/${id}`, { method: 'DELETE', auth: true }),
  addStockMovement: (id, payload) =>
    request(`/admin/stock/${id}/movement`, { method: 'POST', auth: true, body: payload }),
  getStockQuotes: (id) => request(`/admin/stock/${id}/quotes`, { auth: true }),
  searchStockByPrompt: (payload) =>
    request('/admin/stock/search-prompt', { method: 'POST', auth: true, body: payload }),
  checkStockNetworkPrice: (id, options = {}) =>
    request(`/admin/stock/${id}/check-price`, {
      method: 'POST',
      auth: true,
      body: typeof options === 'boolean' ? { applyToCost: options } : options,
    }),
  checkAllStockNetworkPrices: (applyToCost = false) =>
    request('/admin/stock/check-all-prices', { method: 'POST', auth: true, body: { applyToCost } }),
  applyNetworkPriceToStock: (id) =>
    request(`/admin/stock/${id}/apply-network-price`, { method: 'POST', auth: true }),

  getCategories: () => request('/admin/categories', { auth: true }),
  createCategory: (payload) =>
    request('/admin/categories', { method: 'POST', auth: true, body: payload }),
  updateCategory: (id, payload) =>
    request(`/admin/categories/${id}`, { method: 'PUT', auth: true, body: payload }),
  deleteCategory: (id) =>
    request(`/admin/categories/${id}`, { method: 'DELETE', auth: true }),

  getAdminMenu: () => request('/admin/menu', { auth: true }),
  uploadMenuImage: (dataUrl) =>
    request('/admin/uploads/image', { method: 'POST', auth: true, body: { dataUrl } }),
  createMenuItem: (payload) => request('/admin/menu', { method: 'POST', auth: true, body: payload }),
  updateMenuItem: (id, payload) =>
    request(`/admin/menu/${id}`, { method: 'PUT', auth: true, body: payload }),
  updateMenuAvailability: (id, available) =>
    request(`/admin/menu/${id}/availability`, { method: 'PATCH', auth: true, body: { available } }),
  saveMenuOptionGroups: (id, optionGroups) =>
    request(`/admin/menu/${id}/option-groups`, {
      method: 'PUT',
      auth: true,
      body: { optionGroups },
    }),
  updateMenuPreparedQuantity: (id, payload) =>
    request(`/admin/menu/${id}/prepared-quantity`, { method: 'PATCH', auth: true, body: payload }),
  deleteMenuItem: (id) => request(`/admin/menu/${id}`, { method: 'DELETE', auth: true }),

  getSuggestions: (status = 'PENDING') =>
    request(`/admin/suggestions?status=${encodeURIComponent(status)}`, { auth: true }),
  scanSuggestions: () => request('/admin/suggestions/scan', { method: 'POST', auth: true }),
  applySuggestion: (id, customPrice) =>
    request(`/admin/suggestions/${id}/apply`, { method: 'POST', auth: true, body: { customPrice } }),
  dismissSuggestion: (id) =>
    request(`/admin/suggestions/${id}/dismiss`, { method: 'POST', auth: true }),

  getAdminServiceAreas: () => request('/admin/service-areas', { auth: true }),
  setGlobalFreeDeliveryMin: (freeShippingMinOrder, onlyActive = false) =>
    request('/admin/service-areas/free-delivery-min', {
      method: 'PATCH',
      auth: true,
      body: { freeShippingMinOrder, onlyActive },
    }),
  createServiceArea: (payload) =>
    request('/admin/service-areas', { method: 'POST', auth: true, body: payload }),
  updateServiceArea: (id, payload) =>
    request(`/admin/service-areas/${id}`, { method: 'PUT', auth: true, body: payload }),
  deleteServiceArea: (id) =>
    request(`/admin/service-areas/${id}`, { method: 'DELETE', auth: true }),

  getCoupons: () => request('/admin/coupons', { auth: true }),
  createCoupon: (payload) => request('/admin/coupons', { method: 'POST', auth: true, body: payload }),
  updateCoupon: (id, payload) =>
    request(`/admin/coupons/${id}`, { method: 'PUT', auth: true, body: payload }),
  deleteCoupon: (id) => request(`/admin/coupons/${id}`, { method: 'DELETE', auth: true }),

  getPixSettings: () => request('/admin/settings/pix', { auth: true }),
  updatePixSettings: (payload) =>
    request('/admin/settings/pix', { method: 'PUT', auth: true, body: payload }),
  previewPix: (payload) =>
    request('/admin/settings/pix/preview', { method: 'POST', auth: true, body: payload }),

  getPaymentSettings: () => request('/admin/settings/payments', { auth: true }),
  updatePaymentSettings: (payload) =>
    request('/admin/settings/payments', { method: 'PUT', auth: true, body: payload }),
  getOrderPayments: (orderId) => request(`/admin/orders/${orderId}/payments`, { auth: true }),
  createAdminPaymentSession: (orderId, payload = {}) =>
    request(`/admin/orders/${orderId}/payment-session`, { method: 'POST', auth: true, body: payload }),
  syncPaymentStatus: (paymentId, payload = {}) =>
    request(`/admin/payments/${paymentId}/sync`, { method: 'POST', auth: true, body: payload }),
  cancelGatewayPayment: (paymentId, reason) =>
    request(`/admin/payments/${paymentId}/cancel`, {
      method: 'POST',
      auth: true,
      body: reason ? { reason } : {},
    }),
  refundGatewayPayment: (paymentId, payload = {}, options = {}) =>
    request(`/admin/payments/${paymentId}/refund`, {
      method: 'POST',
      auth: true,
      body: payload,
      headers: options.idempotencyKey ? { 'Idempotency-Key': options.idempotencyKey } : undefined,
    }),

  getAdminStoreProfile: () => request('/admin/settings/profile', { auth: true }),
  updateAdminStoreProfile: (payload) =>
    request('/admin/settings/profile', { method: 'PUT', auth: true, body: payload }),

  getIntegrations: () => request('/admin/integrations', { auth: true }),
  getExternalIntegrations: () => request('/admin/integrations/external', { auth: true }),
  sendTestTransactionalEmail: (to) =>
    request('/admin/integrations/external/test-email', {
      method: 'POST',
      auth: true,
      body: to ? { to } : {},
    }),
  updateIntegration: (provider, payload) =>
    request(`/admin/integrations/${encodeURIComponent(provider)}`, {
      method: 'PUT',
      auth: true,
      body: payload,
    }),
  syncIntegration: (provider) =>
    request(`/admin/integrations/${encodeURIComponent(provider)}/sync`, {
      method: 'POST',
      auth: true,
    }),
  simulateChannelOrder: (provider, payload) =>
    request(`/admin/integrations/${encodeURIComponent(provider)}/simulate-order`, {
      method: 'POST',
      auth: true,
      body: payload,
    }),
};
