import React from 'react';
import { resolveAssetUrl } from '../api/client.js';
import { formatBRL } from '../utils/format.js';
import { DEFAULT_STORE_PROFILE, STORE_TYPE_META } from '../utils/storeThemes.js';
import { BagIcon, SearchIcon } from './Icons.jsx';

export function Header({
  mode,
  onChangeMode,
  cartCount,
  cartSubtotal,
  search,
  onSearchChange,
  onOpenBag,
  adminLoggedIn,
  currentUser,
  onLogout,
  storeProfile = DEFAULT_STORE_PROFILE,
}) {
  const isInternalRoute = mode === 'admin' || mode === 'ops';
  const canAccessAdmin =
    !adminLoggedIn ||
    Boolean(currentUser && ['OWNER', 'ADMIN', 'MANAGER'].includes(currentUser.role));
  const storeName = storeProfile?.store_name || DEFAULT_STORE_PROFILE.store_name;
  const brandInitial = storeName.trim().charAt(0).toUpperCase() || 'D';
  const typeMeta = STORE_TYPE_META[storeProfile?.store_type] || STORE_TYPE_META.CONFEITARIA;

  return (
    <header className="topbar">
      <div className="topbar-inner">
        <button
          type="button"
          className="brand"
          onClick={() => onChangeMode('store')}
        >
          <span className="brand-monogram" aria-hidden="true">
            {storeProfile?.logo_url ? (
              <img src={resolveAssetUrl(storeProfile.logo_url)} alt="" />
            ) : (
              brandInitial
            )}
          </span>
          <span style={{ minWidth: 0 }}>
            <span className="brand-wordmark">{storeName}</span>
            <span className="brand-tag">
              {mode === 'ops'
                ? 'Operação da cozinha'
                : mode === 'admin'
                ? 'Gestão da loja'
                : storeProfile?.store_subtitle || typeMeta.subtitle}
            </span>
          </span>
        </button>

        {!isInternalRoute && mode === 'store' && (
          <div className="topbar-search">
            <span className="topbar-search-icon">
              <SearchIcon size={16} />
            </span>
            <input
              type="search"
              aria-label="Buscar itens no cardápio"
              className="topbar-search-input"
              placeholder={typeMeta.searchPlaceholder}
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
            />
          </div>
        )}

        <nav className="nav-switch" aria-label="Navegação principal">
          <button
            type="button"
            className={`nav-pill ${mode === 'store' ? 'active' : ''}`}
            onClick={() => onChangeMode('store')}
          >
            {isInternalRoute ? 'Ver loja' : 'Cardápio'}
          </button>

          {!isInternalRoute && (
            <button
              type="button"
              className={`nav-pill ${mode === 'track' ? 'active' : ''}`}
              onClick={() => onChangeMode('track')}
            >
              <span className="nav-label-full">Acompanhar pedido</span>
              <span className="nav-label-short">Pedidos</span>
            </button>
          )}

          {!isInternalRoute && adminLoggedIn && (
            <button
              type="button"
              className="nav-pill"
              onClick={() => onChangeMode('ops')}
            >
              Operação
            </button>
          )}

          {!isInternalRoute && (
            <button
              type="button"
              aria-label={cartCount > 0 ? `Abrir sacola com ${cartCount} item(ns)` : 'Abrir sacola'}
              className={`bag-pill ${cartCount === 0 ? 'empty' : ''}`}
              onClick={() => {
                if (mode !== 'store') onChangeMode('store');
                if (onOpenBag) onOpenBag();
              }}
            >
              <BagIcon size={16} />
              {cartCount > 0 ? (
                <span className="bag-pill-amount">{formatBRL(cartSubtotal)}</span>
              ) : (
                <span>Sacola</span>
              )}
              {cartCount > 0 && <span className="bag-count-chip">{cartCount}</span>}
            </button>
          )}

          {isInternalRoute && (
            <button
              type="button"
              className={`nav-pill ${mode === 'ops' ? 'active' : ''}`}
              onClick={() => onChangeMode('ops')}
            >
              Operação
            </button>
          )}

          {isInternalRoute && canAccessAdmin && (
            <button
              type="button"
              className={`nav-pill ${mode === 'admin' ? 'active' : ''}`}
              onClick={() => onChangeMode('admin')}
            >
              Gestão
            </button>
          )}

          {isInternalRoute && adminLoggedIn && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={onLogout}>
              Sair
            </button>
          )}
        </nav>
      </div>
    </header>
  );
}
