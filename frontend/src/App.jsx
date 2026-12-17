import React, { useCallback, useEffect, useState } from 'react';
import { api, getAdminToken, setAdminToken } from './api/client.js';
import { Header } from './components/Header.jsx';
import { Toast } from './components/Toast.jsx';
import { AdminPage } from './pages/AdminPage.jsx';
import { OperationsPage } from './pages/OperationsPage';
import { StorefrontPage } from './pages/StorefrontPage.jsx';
import { TrackOrderPage } from './pages/TrackOrderPage.jsx';
import { DEFAULT_STORE_PROFILE, applyStoreTheme } from './utils/storeThemes.js';

function parseLocationState() {
  const hash = window.location.hash || '';
  const path = window.location.pathname || '';
  const hashQuery = hash.includes('?') ? hash.split('?')[1] : '';
  const params = new URLSearchParams(hashQuery || window.location.search || '');
  const orderCode = (params.get('order') || '').trim().toUpperCase();
  const checkoutReturn = (params.get('checkout_return') || '').trim().toLowerCase();

  let mode = 'store';
  if (hash.startsWith('#/operacao') || path === '/operacao' || path.startsWith('/operacao/')) {
    mode = 'ops';
  } else if (hash.startsWith('#/admin') || path === '/admin' || path.startsWith('/admin/')) {
    mode = 'admin';
  } else if (hash.startsWith('#/track') || path === '/track' || orderCode) {
    mode = 'track';
  }
  return { mode, orderCode, checkoutReturn };
}

export default function App() {
  const [initialNav] = useState(parseLocationState);
  const [mode, setMode] = useState(initialNav.mode);
  const [cart, setCart] = useState(() => {
    try {
      const saved = localStorage.getItem('docie_cart');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });
  const [search, setSearch] = useState('');
  const [mobileCartOpen, setMobileCartOpen] = useState(false);
  const [lastOrderCode, setLastOrderCode] = useState(initialNav.orderCode || '');
  const [checkoutReturnHint, setCheckoutReturnHint] = useState(initialNav.checkoutReturn || '');
  const [adminLoggedIn, setAdminLoggedIn] = useState(() => Boolean(getAdminToken()));
  const [currentUser, setCurrentUser] = useState(null);
  const [authChecking, setAuthChecking] = useState(() => Boolean(getAdminToken()));
  const [authError, setAuthError] = useState('');
  const [authRetryCount, setAuthRetryCount] = useState(0);
  const [toast, setToast] = useState(null);
  const [storeProfile, setStoreProfile] = useState(() => {
    try {
      const saved = localStorage.getItem('docie_store_profile');
      return saved ? { ...DEFAULT_STORE_PROFILE, ...JSON.parse(saved) } : DEFAULT_STORE_PROFILE;
    } catch {
      return DEFAULT_STORE_PROFILE;
    }
  });

  useEffect(() => {
    applyStoreTheme(storeProfile);
    try {
      localStorage.setItem('docie_store_profile', JSON.stringify(storeProfile));
    } catch {
      // Ignore storage quota errors
    }
  }, [storeProfile]);

  useEffect(() => {
    let active = true;
    api
      .getPublicStoreProfile()
      .then((res) => {
        if (active && res?.profile) {
          setStoreProfile({ ...DEFAULT_STORE_PROFILE, ...res.profile });
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    if (!adminLoggedIn || !getAdminToken()) {
      setCurrentUser(null);
      setAuthError('');
      setAuthChecking(false);
      return () => {
        active = false;
      };
    }

    if (currentUser) {
      setAuthError('');
      setAuthChecking(false);
      return () => {
        active = false;
      };
    }

    setAuthChecking(true);
    setAuthError('');
    api
      .getMe()
      .then((res) => {
        if (active && res?.user) {
          setCurrentUser(res.user);
          setAuthError('');
        }
      })
      .catch((err) => {
        if (!active) return;
        if (err.status === 401 || err.status === 403) {
          setAdminToken('');
          setAdminLoggedIn(false);
          setCurrentUser(null);
          setAuthError('');
        } else {
          setAuthError(err.message || 'Não foi possível validar sua sessão.');
        }
      })
      .finally(() => {
        if (active) setAuthChecking(false);
      });

    return () => {
      active = false;
    };
  }, [adminLoggedIn, currentUser, authRetryCount]);

  useEffect(() => {
    try {
      localStorage.setItem('docie_cart', JSON.stringify(cart));
    } catch {
      // Ignore storage quota errors
    }
  }, [cart]);

  useEffect(() => {
    setMobileCartOpen(false);
    const hashMap = {
      store: '#/',
      track: '#/track',
      ops: '#/operacao',
      admin: '#/admin',
    };
    const targetHash = hashMap[mode] || '#/';
    const keepTrackParams = mode === 'track' && window.location.hash.startsWith('#/track');
    if (window.location.pathname !== '/') {
      window.history.replaceState(null, '', `/${targetHash}`);
    } else if (!keepTrackParams && window.location.hash !== targetHash) {
      window.location.hash = targetHash;
    }
  }, [mode]);

  useEffect(() => {
    function handleLocationSync() {
      const next = parseLocationState();
      setMode(next.mode);
      if (next.orderCode) setLastOrderCode(next.orderCode);
      if (next.checkoutReturn) setCheckoutReturnHint(next.checkoutReturn);
    }
    window.addEventListener('hashchange', handleLocationSync);
    window.addEventListener('popstate', handleLocationSync);
    return () => {
      window.removeEventListener('hashchange', handleLocationSync);
      window.removeEventListener('popstate', handleLocationSync);
    };
  }, []);

  const showToast = useCallback((message, type = 'info') => {
    setToast({ message, type });
    window.clearTimeout(window.__docieToastTimer);
    window.__docieToastTimer = window.setTimeout(() => setToast(null), 4200);
  }, []);

  const handleAuthSuccess = useCallback((token, user) => {
    if (token) setAdminToken(token);
    setAuthError('');
    setAuthChecking(false);
    setAdminLoggedIn(true);
    setCurrentUser(user || null);
  }, []);

  const handleSessionExpired = useCallback(() => {
    setAdminToken('');
    setAdminLoggedIn(false);
    setCurrentUser(null);
    setAuthError('');
    setAuthChecking(false);
  }, []);

  const handleRetryAuth = useCallback(() => {
    setAuthRetryCount((c) => c + 1);
  }, []);

  const handleOpenAdmin = useCallback(() => {
    setMode('admin');
  }, []);

  const handleOpenOperations = useCallback(() => {
    setMode('ops');
  }, []);

  async function handleLogout() {
    await api.logout().catch(() => {});
    setAdminToken('');
    setAdminLoggedIn(false);
    setCurrentUser(null);
    setAuthError('');
    showToast('Sessão encerrada.', 'info');
  }

  const cartCount = cart.reduce((sum, item) => sum + item.quantity, 0);
  const cartSubtotal = cart.reduce(
    (sum, item) => sum + Number(item.unit_price_with_options ?? item.sale_price) * item.quantity,
    0
  );

  return (
    <div>
      <Header
        mode={mode}
        onChangeMode={setMode}
        cartCount={cartCount}
        cartSubtotal={cartSubtotal}
        search={search}
        onSearchChange={setSearch}
        onOpenBag={() => setMobileCartOpen(true)}
        adminLoggedIn={adminLoggedIn}
        currentUser={currentUser}
        onLogout={handleLogout}
        storeProfile={storeProfile}
      />

      {mode === 'ops' ? (
        <OperationsPage
          showToast={showToast}
          isAuthenticated={adminLoggedIn}
          currentUser={currentUser}
          authChecking={authChecking}
          authError={authError}
          onRetryAuth={handleRetryAuth}
          onAuthSuccess={handleAuthSuccess}
          onSessionExpired={handleSessionExpired}
          onOpenAdmin={handleOpenAdmin}
          storeProfile={storeProfile}
        />
      ) : mode === 'admin' ? (
        <AdminPage
          showToast={showToast}
          isAuthenticated={adminLoggedIn}
          currentUser={currentUser}
          authChecking={authChecking}
          authError={authError}
          onRetryAuth={handleRetryAuth}
          onAuthSuccess={handleAuthSuccess}
          onSessionExpired={handleSessionExpired}
          onOpenOperations={handleOpenOperations}
          storeProfile={storeProfile}
          onStoreProfileChange={setStoreProfile}
        />
      ) : (
        <main className="container">
          {mode === 'store' && (
            <StorefrontPage
              cart={cart}
              setCart={setCart}
              search={search}
              setSearch={setSearch}
              mobileCartOpen={mobileCartOpen}
              setMobileCartOpen={setMobileCartOpen}
              showToast={showToast}
              onOrderCreated={(code) => {
                setLastOrderCode(code);
                setCheckoutReturnHint('');
              }}
              onOpenTrack={(code) => {
                if (code) setLastOrderCode(code);
                setCheckoutReturnHint('');
                setMode('track');
              }}
              storeProfile={storeProfile}
            />
          )}
          {mode === 'track' && (
            <TrackOrderPage
              initialOrderCode={lastOrderCode}
              checkoutReturn={checkoutReturnHint}
              showToast={showToast}
            />
          )}
        </main>
      )}

      <Toast toast={toast} />
    </div>
  );
}
