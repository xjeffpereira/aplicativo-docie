import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { api, resolveAssetUrl } from '../api/client.js';
import {
  BarChartIcon,
  CakeIcon,
  LinkIcon,
  MapPinIcon,
  MenuIcon,
  PackageIcon,
  PaletteIcon,
  QrCodeIcon,
  ReceiptIcon,
  TagIcon,
  TicketIcon,
} from '../components/Icons.jsx';
import { Button, Card, Drawer, ErrorState, FormField, LoadingState } from '../components/ui';
import { CouponsTab } from '../components/admin/CouponsTab.jsx';
import { IntegrationsTab } from '../components/admin/IntegrationsTab.jsx';
import { MenuTab } from '../components/admin/MenuTab.jsx';
import { OrdersTab } from '../components/admin/OrdersTab.jsx';
import { PixSettingsTab } from '../components/admin/PixSettingsTab.jsx';
import { ReportsTab } from '../components/admin/ReportsTab.jsx';
import { ServiceAreasTab } from '../components/admin/ServiceAreasTab.jsx';
import { StockTab } from '../components/admin/StockTab.jsx';
import { StoreProfileTab } from '../components/admin/StoreProfileTab.jsx';
import { SuggestionsTab } from '../components/admin/SuggestionsTab.jsx';
import { formatBRL } from '../utils/format.js';
import { DEFAULT_STORE_PROFILE } from '../utils/storeThemes.js';

const ADMIN_ONLY_TABS = new Set(['pix', 'integrations', 'profile']);

export function AdminPage({
  showToast,
  isAuthenticated = false,
  currentUser,
  authChecking = false,
  authError = '',
  onRetryAuth,
  onAuthSuccess,
  onSessionExpired,
  onOpenOperations,
  storeProfile = DEFAULT_STORE_PROFILE,
  onStoreProfileChange,
}) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loggingIn, setLoggingIn] = useState(false);

  const [tab, setTab] = useState('orders');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');

  const [dashboard, setDashboard] = useState(null);
  const [orders, setOrders] = useState([]);
  const [stockItems, setStockItems] = useState([]);
  const [menuItems, setMenuItems] = useState([]);
  const [suggestions, setSuggestions] = useState([]);
  const [areas, setAreas] = useState([]);
  const [coupons, setCoupons] = useState([]);

  const userRole = currentUser?.role;
  const isOperatorOnly = userRole === 'OPERATOR';
  const canAccessAdmin = Boolean(
    userRole && ['OWNER', 'ADMIN', 'MANAGER'].includes(userRole)
  );
  const canAccessSettings = Boolean(userRole && ['OWNER', 'ADMIN'].includes(userRole));

  const loadAllAdminData = useCallback(async () => {
    if (!isAuthenticated || !canAccessAdmin) return;
    try {
      setLoading(true);
      setLoadError('');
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
      if (err.status === 401) {
        onSessionExpired?.();
        showToast('Sessão expirada. Faça login novamente.', 'error');
      } else {
        setLoadError(err.message || 'Erro ao carregar o painel administrativo.');
        showToast(err.message, 'error');
      }
    } finally {
      setLoading(false);
    }
  }, [isAuthenticated, canAccessAdmin, onSessionExpired, showToast]);

  useEffect(() => {
    if (!isAuthenticated) {
      setDashboard(null);
      setOrders([]);
      setStockItems([]);
      setMenuItems([]);
      setSuggestions([]);
      setAreas([]);
      setCoupons([]);
      setLoadError('');
      setMobileMenuOpen(false);
      return;
    }
    if (!authChecking && !authError && canAccessAdmin) {
      loadAllAdminData();
    }
  }, [isAuthenticated, authChecking, authError, canAccessAdmin, loadAllAdminData]);

  async function handleLogin(e) {
    e.preventDefault();
    try {
      setLoggingIn(true);
      const res = await api.login(email, password);
      setPassword('');
      onAuthSuccess?.(res.token, res.user);
      showToast(`Bem-vindo, ${res.user.name}.`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setLoggingIn(false);
    }
  }

  const pendingOrders = dashboard?.revenue?.pending_orders_count ?? 0;
  const lowStockCount = dashboard?.lowStockCount ?? 0;
  const pendingSuggestions = dashboard?.pendingSuggestionsCount ?? 0;
  const webhookAlertsCount = dashboard?.webhookAlertsCount ?? 0;

  const navItems = useMemo(() => {
    const items = [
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
        id: 'reports',
        Icon: BarChartIcon,
        label: 'Relatórios',
        count: webhookAlertsCount > 0 ? `${webhookAlertsCount} alerta(s)` : 'CSV',
        alert: webhookAlertsCount > 0,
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
    return canAccessSettings
      ? items
      : items.filter((item) => !ADMIN_ONLY_TABS.has(item.id));
  }, [
    canAccessSettings,
    pendingOrders,
    orders.length,
    lowStockCount,
    stockItems.length,
    menuItems.length,
    pendingSuggestions,
    areas.length,
    coupons.length,
    webhookAlertsCount,
  ]);

  useEffect(() => {
    if (!navItems.some((item) => item.id === tab)) {
      setTab('orders');
    }
  }, [navItems, tab]);

  if (!isAuthenticated) {
    return (
      <main className="container">
        <div className="admin-login-wrap">
          <form onSubmit={handleLogin}>
            <Card style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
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
              <FormField label="E-mail do administrador" required>
                <input
                  type="email"
                  required
                  className="input"
                  autoComplete="email"
                  placeholder="gestor@sua-loja.com.br"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </FormField>
              <FormField label="Senha" required>
                <input
                  type="password"
                  required
                  className="input"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                />
              </FormField>
              <Button type="submit" fullWidth size="lg" loading={loggingIn}>
                {loggingIn ? 'Entrando...' : 'Entrar no painel'}
              </Button>
            </Card>
          </form>
        </div>
      </main>
    );
  }

  if (authChecking) {
    return (
      <main className="container" style={{ paddingTop: 28 }}>
        <LoadingState
          title="Verificando permissões..."
          description="Confirmando perfil de acesso ao painel administrativo."
          rows={3}
        />
      </main>
    );
  }

  if (authError || !currentUser) {
    return (
      <main className="container" style={{ paddingTop: 28 }}>
        <ErrorState
          title="Não foi possível validar sua sessão"
          message={authError || 'Tente novamente para carregar suas permissões de acesso.'}
          onRetry={onRetryAuth}
        />
      </main>
    );
  }

  if (isOperatorOnly || !canAccessAdmin) {
    return (
      <main className="container">
        <div className="admin-login-wrap">
          <Card
            title="Acesso de Operação"
            subtitle="Seu usuário possui perfil operacional, voltado ao acompanhamento rápido da fila de pedidos."
          >
            {onOpenOperations && (
              <Button fullWidth size="lg" onClick={onOpenOperations}>
                Ir para fila de pedidos
              </Button>
            )}
          </Card>
        </div>
      </main>
    );
  }

  const activeNavItem = navItems.find((item) => item.id === tab) || navItems[0];

  function selectTab(nextTab) {
    setTab(nextTab);
    setMobileMenuOpen(false);
  }

  return (
    <div className="admin-shell">
      <div className="admin-mobile-bar">
        <div className="admin-mobile-current">
          <span className="admin-mobile-kicker">Gestão da loja</span>
          <span className="admin-mobile-title">{activeNavItem?.label}</span>
        </div>
        <div className="flex-gap">
          {onOpenOperations && (
            <Button variant="secondary" size="sm" onClick={onOpenOperations}>
              Operação
            </Button>
          )}
          <Button
            variant="primary"
            size="sm"
            leftIcon={<MenuIcon size={16} />}
            aria-expanded={mobileMenuOpen}
            onClick={() => setMobileMenuOpen(true)}
          >
            Menu
            {(pendingOrders > 0 || lowStockCount > 0) && (
              <span className="admin-menu-alert-pill" aria-label="Alertas pendentes">
                {pendingOrders + lowStockCount}
              </span>
            )}
          </Button>
        </div>
      </div>

      <Drawer
        open={mobileMenuOpen}
        onClose={() => setMobileMenuOpen(false)}
        title="Seções da gestão"
        side="left"
      >
        <nav className="admin-drawer-nav" aria-label="Menu administrativo">
          {navItems.map((item) => {
            const NavIcon = item.Icon;
            return (
              <button
                key={item.id}
                type="button"
                className={`admin-drawer-item ${tab === item.id ? 'active' : ''}`}
                onClick={() => selectTab(item.id)}
              >
                <span className="admin-nav-label">
                  <NavIcon size={16} />
                  <span>{item.label}</span>
                </span>
                <span className="muted tabular">{item.count}</span>
              </button>
            );
          })}
          {onOpenOperations && (
            <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--border)' }}>
              <Button
                variant="secondary"
                fullWidth
                onClick={() => {
                  setMobileMenuOpen(false);
                  onOpenOperations();
                }}
              >
                Abrir fila operacional
              </Button>
            </div>
          )}
        </nav>
      </Drawer>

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
              onClick={() => selectTab(item.id)}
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
              <div className="kpi-label">Ticket médio</div>
              <div className="kpi-value" style={{ color: 'var(--blue)' }}>
                {formatBRL(dashboard.averageTicket ?? 0)}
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
          <LoadingState
            title="Carregando painel administrativo..."
            description="Sincronizando pedidos, insumos, cardápio, bairros e cupons."
            rows={4}
          />
        ) : loadError && orders.length === 0 ? (
          <ErrorState
            title="Erro ao carregar painel"
            message={loadError}
            onRetry={loadAllAdminData}
          />
        ) : (
          <>
            {tab === 'orders' && (
              <OrdersTab
                orders={orders}
                onReload={loadAllAdminData}
                onOpenOperations={onOpenOperations}
                showToast={showToast}
              />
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
            {tab === 'reports' && (
              <ReportsTab canAccessSettings={canAccessSettings} showToast={showToast} />
            )}
            {tab === 'pix' && canAccessSettings && <PixSettingsTab showToast={showToast} />}
            {tab === 'integrations' && canAccessSettings && (
              <IntegrationsTab
                menuItems={menuItems}
                onReloadOrders={loadAllAdminData}
                showToast={showToast}
              />
            )}
            {tab === 'profile' && canAccessSettings && (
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
