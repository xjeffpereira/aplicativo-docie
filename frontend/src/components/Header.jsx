import React from 'react';
import { formatBRL } from '../utils/format.js';

export function Header({
  mode,
  onChangeMode,
  cartCount,
  cartSubtotal,
  search,
  onSearchChange,
  onOpenBag,
  adminLoggedIn,
  onLogout,
}) {
  const isAdminRoute = mode === 'admin';

  return (
    <header className="topbar">
      <div className="topbar-inner">
        <div
          className="brand"
          style={{ cursor: 'pointer' }}
          onClick={() => onChangeMode('store')}
        >
          <div className="brand-mark">D</div>
          <div>
            <div className="brand-title">
              Dociê {isAdminRoute ? '• Portal do Parceiro' : ''}
            </div>
            <div className="brand-sub">
              {isAdminRoute
                ? 'Gestor de Pedidos, Estoque & Cardápio'
                : 'Confeitaria Artesanal • Entrega por bairro'}
            </div>
          </div>
        </div>

        {!isAdminRoute && mode === 'store' && (
          <div className="topbar-search">
            <span className="topbar-search-icon">🔍</span>
            <input
              type="search"
              className="topbar-search-input"
              placeholder="Busque por brigadeiro, bolo, brownie..."
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
            />
          </div>
        )}

        <nav className="nav-switch">
          <button
            className={`nav-pill ${mode === 'store' ? 'active' : ''}`}
            onClick={() => onChangeMode('store')}
          >
            {isAdminRoute ? 'Ver Loja' : 'Cardápio'}
          </button>

          {!isAdminRoute && (
            <button
              className={`nav-pill ${mode === 'track' ? 'active' : ''}`}
              onClick={() => onChangeMode('track')}
            >
              Pedidos
            </button>
          )}

          {!isAdminRoute && (
            <button
              type="button"
              className={`bag-pill ${cartCount === 0 ? 'empty' : ''}`}
              onClick={() => {
                if (mode !== 'store') onChangeMode('store');
                if (onOpenBag) onOpenBag();
              }}
            >
              <span>🛍️</span>
              <span>
                {cartCount > 0 ? `${formatBRL(cartSubtotal)} • ${cartCount}` : 'Sacola'}
              </span>
            </button>
          )}

          {isAdminRoute && adminLoggedIn && (
            <button className="btn btn-secondary btn-sm" onClick={onLogout}>
              Sair
            </button>
          )}
        </nav>
      </div>
    </header>
  );
}
