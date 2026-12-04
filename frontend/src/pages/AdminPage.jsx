import React, { useEffect, useMemo, useState } from 'react';
import { api, getAdminToken, setAdminToken } from '../api/client.js';
import { CouponsTab } from '../components/admin/CouponsTab.jsx';
import { MenuTab } from '../components/admin/MenuTab.jsx';
import { OrdersTab } from '../components/admin/OrdersTab.jsx';
import { ServiceAreasTab } from '../components/admin/ServiceAreasTab.jsx';
import { StockTab } from '../components/admin/StockTab.jsx';
import { SuggestionsTab } from '../components/admin/SuggestionsTab.jsx';
import { ACTIVE_ORDER_STATUSES, formatBRL } from '../utils/format.js';

export function AdminPage({ showToast, onAuthChange }) {
  const [token, setToken] = useState(getAdminToken);
  const [email, setEmail] = useState('admin@docie.com.br');
  const [password, setPassword] = useState('');
  const [loggingIn, setLoggingIn] = useState(false);

  const [tab, setTab] = useState('orders');
  const [loading, setLoading] = useState(false);

  const [dashboard, setDashboard] = useState(null);
  const [orders, setOrders] = useState([]);
  const [stockItems, setStockItems] = useState([]);
  const [menuItems, setMenuItems] = useState([]);
  const [suggestions, setSuggestions] = useState([]);
  const [areas, setAreas] = useState([]);
  const [coupons, setCoupons] = useState([]);

  async function loadAllAdminData() {
    if (!getAdminToken()) return;
    try {
      setLoading(true);
      const [dashRes, ordersRes, stockRes, menuRes, sugRes, areasRes, couponsRes] =
        await Promise.all([
          api.getDashboard(),
          api.getOrders(),
          api.getStock(),
          api.getAdminMenu(),
          api.getSuggestions('PENDING'),
          api.getAdminServiceAreas(),
          api.getCoupons(),
        ]);

      setDashboard(dashRes);
      setOrders(ordersRes.orders || []);
      setStockItems(stockRes.items || []);
      setMenuItems(menuRes.items || []);
      setSuggestions(sugRes.suggestions || []);
      setAreas(areasRes.areas || []);
      setCoupons(couponsRes.coupons || []);
    } catch (err) {
      if (err.status === 401 || err.status === 403) {
        setAdminToken('');
        setToken('');
        onAuthChange(false);
        showToast('Sessão expirada. Faça login novamente.', 'error');
      } else {
        showToast(err.message, 'error');
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (token) {
      loadAllAdminData();
    }
  }, [token]);

  async function handleLogin(e) {
    e.preventDefault();
    try {
      setLoggingIn(true);
      const res = await api.login(email, password);
      setAdminToken(res.token);
      setToken(res.token);
      onAuthChange(true);
      showToast(`Bem-vindo, ${res.user.name}!`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setLoggingIn(false);
    }
  }

  if (!token) {
    return (
      <div style={{ maxWidth: 440, margin: '32px auto' }}>
        <form onSubmit={handleLogin} className="card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div>
            <h2>Acesso Administrativo</h2>
            <p className="muted" style={{ marginTop: 4 }}>
              Entre para gerenciar pedidos, estoque com busca de preços na rede, cardápio, bairros e cupons.
            </p>
          </div>
          <div className="field">
            <label>E-mail do Administrador</label>
            <input
              type="email"
              required
              className="input"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <div className="field">
            <label>Senha</label>
            <input
              type="password"
              required
              className="input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
            />
          </div>
          <button type="submit" className="btn btn-primary" disabled={loggingIn}>
            {loggingIn ? 'Entrando...' : 'Entrar no Painel Admin'}
          </button>
          <p className="muted" style={{ fontSize: '0.78rem' }}>
            Credencial inicial padrão (seed): <code>admin@docie.com.br</code> / <code>admin123</code>
          </p>
        </form>
      </div>
    );
  }

  const tabs = [
    { id: 'orders', label: `Pedidos (${orders.length})` },
    { id: 'stock', label: `Estoque & Rede (${stockItems.length})` },
    { id: 'menu', label: `Cardápio & Receitas (${menuItems.length})` },
    { id: 'suggestions', label: `Sugestões de Preço (${suggestions.length})` },
    { id: 'areas', label: `Bairros & Frete (${areas.length})` },
    { id: 'coupons', label: `Cupons (${coupons.length})` },
  ];

  return (
    <div>
      {dashboard && (
        <div className="kpi-grid">
          <div className="kpi-card">
            <div className="kpi-label">Faturamento (Pedidos Ativos)</div>
            <div className="kpi-value" style={{ color: 'var(--accent)' }}>
              {formatBRL(dashboard.revenue?.total_revenue)}
            </div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">Pedidos Pendentes</div>
            <div className="kpi-value">{dashboard.revenue?.pending_orders_count ?? 0}</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">Alertas de Estoque Baixo</div>
            <div className="kpi-value" style={{ color: dashboard.lowStockCount > 0 ? 'var(--red)' : 'var(--green)' }}>
              {dashboard.lowStockCount}
            </div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">Promoções na Rede</div>
            <div className="kpi-value" style={{ color: 'var(--green)' }}>
              {dashboard.promoFoundCount}
            </div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">Sugestões de Preço</div>
            <div className="kpi-value" style={{ color: 'var(--gold)' }}>
              {dashboard.pendingSuggestionsCount}
            </div>
          </div>
        </div>
      )}

      <div className="tabs-bar">
        {tabs.map((t) => (
          <button
            key={t.id}
            className={`nav-pill ${tab === t.id ? 'active' : ''}`}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {loading && orders.length === 0 ? (
        <div className="card">Carregando painel administrativo...</div>
      ) : (
        <>
          {tab === 'orders' && (
            <OrdersTab orders={orders} onReload={loadAllAdminData} showToast={showToast} />
          )}
          {tab === 'stock' && (
            <StockTab stockItems={stockItems} onReload={loadAllAdminData} showToast={showToast} />
          )}
          {tab === 'menu' && (
            <MenuTab
              menuItems={menuItems}
              stockItems={stockItems}
              onReload={loadAllAdminData}
              showToast={showToast}
            />
          )}
          {tab === 'suggestions' && (
            <SuggestionsTab
              suggestions={suggestions}
              onReload={loadAllAdminData}
              showToast={showToast}
            />
          )}
          {tab === 'areas' && (
            <ServiceAreasTab areas={areas} onReload={loadAllAdminData} showToast={showToast} />
          )}
          {tab === 'coupons' && (
            <CouponsTab coupons={coupons} onReload={loadAllAdminData} showToast={showToast} />
          )}
        </>
      )}
    </div>
  );
}
