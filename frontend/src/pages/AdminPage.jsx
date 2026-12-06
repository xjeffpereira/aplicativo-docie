import React, { useEffect, useState } from 'react';
import { api, getAdminToken, resolveAssetUrl, setAdminToken } from '../api/client.js';
import {
  CakeIcon,
  LinkIcon,
  MapPinIcon,
  PackageIcon,
  PaletteIcon,
  QrCodeIcon,
  ReceiptIcon,
  TagIcon,
  TicketIcon,
} from '../components/Icons.jsx';
import { CouponsTab } from '../components/admin/CouponsTab.jsx';
import { IntegrationsTab } from '../components/admin/IntegrationsTab.jsx';
import { MenuTab } from '../components/admin/MenuTab.jsx';
import { OrdersTab } from '../components/admin/OrdersTab.jsx';
import { PixSettingsTab } from '../components/admin/PixSettingsTab.jsx';
import { ServiceAreasTab } from '../components/admin/ServiceAreasTab.jsx';
import { StockTab } from '../components/admin/StockTab.jsx';
import { StoreProfileTab } from '../components/admin/StoreProfileTab.jsx';
import { SuggestionsTab } from '../components/admin/SuggestionsTab.jsx';
import { formatBRL } from '../utils/format.js';
import { DEFAULT_STORE_PROFILE } from '../utils/storeThemes.js';

export function AdminPage({
  showToast,
  onAuthChange,
  storeProfile = DEFAULT_STORE_PROFILE,
  onStoreProfileChange,
}) {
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
      showToast(`Bem-vindo, ${res.user.name}.`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setLoggingIn(false);
    }
  }

  if (!token) {
    return (
      <main className="container">
        <div className="admin-login-wrap">
          <form
            onSubmit={handleLogin}
            className="card"
            style={{ display: 'flex', flexDirection: 'column', gap: 16, padding: 28 }}
          >
            <div style={{ textAlign: 'center', marginBottom: 4 }}>
              <div
                className="brand-monogram"
                style={{ margin: '0 auto 14px', width: 52, height: 52, fontSize: '1.65rem' }}
                aria-hidden="true"
              >
                {storeProfile?.logo_url ? (
                  <img src={resolveAssetUrl(storeProfile.logo_url)} alt="" />
                ) : (
                  (storeProfile?.store_name || 'D').trim().charAt(0).toUpperCase()
                )}
              </div>
              <h1 style={{ fontSize: '1.9rem' }}>
                {storeProfile?.store_name || DEFAULT_STORE_PROFILE.store_name}
              </h1>
              <p className="muted" style={{ marginTop: 6 }}>
                Acesse o painel de pedidos, estoque com radar de preços, cardápio, bairros, cupons e identidade da loja.
              </p>
            </div>
            <div className="field">
              <label>E-mail do administrador</label>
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
              {loggingIn ? 'Entrando...' : 'Entrar no painel'}
            </button>
            <p className="muted" style={{ fontSize: '0.78rem', textAlign: 'center', margin: 0 }}>
              Acesso padrão: <code>admin@docie.com.br</code> / <code>admin123</code>
            </p>
          </form>
        </div>
      </main>
    );
  }

  const pendingOrders = dashboard?.revenue?.pending_orders_count ?? 0;
  const lowStockCount = dashboard?.lowStockCount ?? 0;
  const pendingSuggestions = dashboard?.pendingSuggestionsCount ?? 0;

  const navItems = [
    {
      id: 'orders',
      Icon: ReceiptIcon,
      label: 'Pedidos',
      count: pendingOrders > 0 ? `${pendingOrders} novo(s)` : orders.length,
      alert: pendingOrders > 0,
    },
    {
      id: 'stock',
      Icon: PackageIcon,
      label: 'Estoque e Radar',
      count: lowStockCount > 0 ? `${lowStockCount} baixo` : stockItems.length,
      alert: lowStockCount > 0,
    },
    {
      id: 'menu',
      Icon: CakeIcon,
      label: 'Cardápio e Receitas',
      count: menuItems.length,
      alert: false,
    },
    {
      id: 'suggestions',
      Icon: TagIcon,
      label: 'Sugestões de Preço',
      count: pendingSuggestions,
      alert: pendingSuggestions > 0,
    },
    {
      id: 'areas',
      Icon: MapPinIcon,
      label: 'Bairros e Entrega',
      count: areas.length,
      alert: false,
    },
    {
      id: 'coupons',
      Icon: TicketIcon,
      label: 'Cupons',
      count: coupons.length,
      alert: false,
    },
    {
      id: 'pix',
      Icon: QrCodeIcon,
      label: 'Chave PIX',
      count: 'Auto',
      alert: false,
    },
    {
      id: 'integrations',
      Icon: LinkIcon,
      label: 'Integrações',
      count: '2 canais',
      alert: false,
    },
    {
      id: 'profile',
      Icon: PaletteIcon,
      label: 'Identidade e Tema',
      count: 'Loja',
      alert: false,
    },
  ];

  return (
    <div className="admin-shell">
      <aside className="admin-sidebar">
        <div className="admin-store-status">
          <div className="admin-status-title">
            <span className="admin-status-dot" />
            <span>Loja aberta</span>
          </div>
          <div className="admin-status-sub">Recebendo pedidos online</div>
        </div>

        {navItems.map((item) => {
          const NavIcon = item.Icon;
          return (
            <button
              key={item.id}
              type="button"
              className={`admin-nav-btn ${tab === item.id ? 'active' : ''}`}
              onClick={() => setTab(item.id)}
            >
              <span className="admin-nav-label">
                <NavIcon size={16} />
                <span>{item.label}</span>
              </span>
              <span className={`admin-nav-count ${item.alert && tab !== item.id ? 'alert' : ''}`}>
                {item.count}
              </span>
            </button>
          );
        })}
      </aside>

      <main className="admin-main">
        {dashboard && (
          <div className="kpi-grid">
            <div className="kpi-card">
              <div className="kpi-label">Faturamento (ativos)</div>
              <div className="kpi-value" style={{ color: 'var(--accent)' }}>
                {formatBRL(dashboard.revenue?.total_revenue)}
              </div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Aguardando aceite</div>
              <div
                className="kpi-value"
                style={{ color: pendingOrders > 0 ? 'var(--gold)' : 'var(--ink)' }}
              >
                {pendingOrders}
              </div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Estoque baixo</div>
              <div
                className="kpi-value"
                style={{ color: lowStockCount > 0 ? 'var(--red)' : 'var(--green)' }}
              >
                {lowStockCount}
              </div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Promoções na rede</div>
              <div className="kpi-value" style={{ color: 'var(--green)' }}>
                {dashboard.promoFoundCount}
              </div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Sugestões de preço</div>
              <div className="kpi-value" style={{ color: 'var(--purple)' }}>
                {pendingSuggestions}
              </div>
            </div>
          </div>
        )}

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
            {tab === 'pix' && <PixSettingsTab showToast={showToast} />}
            {tab === 'integrations' && (
              <IntegrationsTab
                menuItems={menuItems}
                onReloadOrders={loadAllAdminData}
                showToast={showToast}
              />
            )}
            {tab === 'profile' && (
              <StoreProfileTab
                storeProfile={storeProfile}
                onStoreProfileChange={onStoreProfileChange}
                showToast={showToast}
              />
            )}
          </>
        )}
      </main>
    </div>
  );
}
