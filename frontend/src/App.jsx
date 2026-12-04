import React, { useEffect, useState } from 'react';
import { getAdminToken, setAdminToken } from './api/client.js';
import { Header } from './components/Header.jsx';
import { Toast } from './components/Toast.jsx';
import { AdminPage } from './pages/AdminPage.jsx';
import { StorefrontPage } from './pages/StorefrontPage.jsx';
import { TrackOrderPage } from './pages/TrackOrderPage.jsx';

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

  useEffect(() => {
    localStorage.setItem('docie_cart', JSON.stringify(cart));
  }, [cart]);

  useEffect(() => {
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
      />

      {mode === 'admin' ? (
        <AdminPage showToast={showToast} onAuthChange={setAdminLoggedIn} />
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
            />
          )}
          {mode === 'track' && <TrackOrderPage initialOrderCode={lastOrderCode} />}
        </main>
      )}

      <Toast toast={toast} />
    </div>
  );
}
