import React from 'react';

export function Header({ mode, onChangeMode, cartCount, adminLoggedIn, onLogout }) {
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
            <div className="brand-title">Dociê {isAdminRoute ? '• Painel Admin' : '— Confeitaria'}</div>
            <div className="brand-sub">
              {isAdminRoute
                ? 'Gestão de pedidos, estoque, cardápio e entregas'
                : 'Cardápio online e entrega calculada por bairro'}
            </div>
          </div>
        </div>

        <nav className="nav-switch">
          <button
            className={`nav-pill ${mode === 'store' ? 'active' : ''}`}
            onClick={() => onChangeMode('store')}
          >
            {isAdminRoute ? 'Ver Cardápio' : `Fazer Pedido${cartCount > 0 ? ` (${cartCount})` : ''}`}
          </button>
          {!isAdminRoute && (
            <button
              className={`nav-pill ${mode === 'track' ? 'active' : ''}`}
              onClick={() => onChangeMode('track')}
            >
              Acompanhar Pedido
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
