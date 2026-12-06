import React, { useEffect, useState } from 'react';
import { api, getAdminToken, setAdminToken } from './api/client.js';
import { Header } from './components/Header.jsx';
import { Toast } from './components/Toast.jsx';
import { AdminPage } from './pages/AdminPage.jsx';
import { StorefrontPage } from './pages/StorefrontPage.jsx';
import { TrackOrderPage } from './pages/TrackOrderPage.jsx';
import { DEFAULT_STORE_PROFILE, applyStoreTheme } from './utils/storeThemes.js';

function resolveModeFromLocation() {
  const hash = window.location.hash;
  const path = window.location.pathname;
  if (hash === '#/admin' || path === '/admin' || path.startsWith('/admin/')) {
    return 'admin';
  }
  if (hash === '#/track' || path === '/track') {
    return 'track';
  }
  return 'store';
}

export default function App() {
  const [mode, setMode] = useState(resolveModeFromLocation);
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
  const [lastOrderCode, setLastOrderCode] = useState('');
  const [adminLoggedIn, setAdminLoggedIn] = useState(() => Boolean(getAdminToken()));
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
    localStorage.setItem('docie_cart', JSON.stringify(cart));
  }, [cart]);

  useEffect(() => {
    setMobileCartOpen(false);
    const hashMap = { store: '#/', track: '#/track', admin: '#/admin' };
    const targetHash = hashMap[mode] || '#/';
    if (window.location.pathname !== '/') {
      window.history.replaceState(null, '', `/${targetHash}`);
    } else if (window.location.hash !== targetHash) {
      window.location.hash = targetHash;
    }
  }, [mode]);

  useEffect(() => {
    function handleLocationSync() {
      setMode(resolveModeFromLocation());
    }
    window.addEventListener('hashchange', handleLocationSync);
    window.addEventListener('popstate', handleLocationSync);
    return () => {
      window.removeEventListener('hashchange', handleLocationSync);
      window.removeEventListener('popstate', handleLocationSync);
    };
  }, []);

  function showToast(message, type = 'info') {
    setToast({ message, type });
    window.clearTimeout(window.__docieToastTimer);
    window.__docieToastTimer = window.setTimeout(() => setToast(null), 4200);
  }

  function handleLogout() {
    setAdminToken('');
    setAdminLoggedIn(false);
    showToast('Sessão administrativa encerrada.', 'info');
  }

  const cartCount = cart.reduce((sum, item) => sum + item.quantity, 0);
  const cartSubtotal = cart.reduce((sum, item) => sum + Number(item.sale_price) * item.quantity, 0);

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
        onLogout={handleLogout}
        storeProfile={storeProfile}
      />

      {mode === 'admin' ? (
        <AdminPage
          showToast={showToast}
          onAuthChange={setAdminLoggedIn}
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
              onOrderCreated={(code) => setLastOrderCode(code)}
              storeProfile={storeProfile}
            />
          )}
          {mode === 'track' && (
            <TrackOrderPage initialOrderCode={lastOrderCode} showToast={showToast} />
          )}
        </main>
      )}

      <Toast toast={toast} />
    </div>
  );
}
