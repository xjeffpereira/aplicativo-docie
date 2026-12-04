import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, resolveAssetUrl } from '../api/client.js';
import { PixPaymentCard } from '../components/PixPaymentCard.jsx';
import { formatBRL } from '../utils/format.js';

function getCategoryVisual(category = '') {
  const key = category.toLowerCase();
  if (key.includes('brigadeiro')) {
    return { icon: '🍫', bg: 'linear-gradient(135deg, #fde68a 0%, #f59e0b 100%)' };
  }
  if (key.includes('bolo')) {
    return { icon: '🍰', bg: 'linear-gradient(135deg, #fecdd3 0%, #fb7185 100%)' };
  }
  if (key.includes('brownie')) {
    return { icon: '🟫', bg: 'linear-gradient(135deg, #d6b49c 0%, #7c4a32 100%)' };
  }
  if (key.includes('torta')) {
    return { icon: '🥧', bg: 'linear-gradient(135deg, #bbf7d0 0%, #22c55e 100%)' };
  }
  if (key.includes('sobremesa') || key.includes('morango')) {
    return { icon: '🍓', bg: 'linear-gradient(135deg, #fecaca 0%, #ef4444 100%)' };
  }
  return { icon: '🧁', bg: 'linear-gradient(135deg, #fce7f3 0%, #ec4899 100%)' };
}

export function StorefrontPage({
  cart,
  setCart,
  search,
  setSearch,
  mobileCartOpen,
  setMobileCartOpen,
  onOrderCreated,
  showToast,
}) {
  const [menuItems, setMenuItems] = useState([]);
  const [areas, setAreas] = useState([]);
  const [loading, setLoading] = useState(true);

  const [category, setCategory] = useState('Todos');
  const [selectedProduct, setSelectedProduct] = useState(null);
  const [modalQty, setModalQty] = useState(1);

  const [selectedAreaId, setSelectedAreaId] = useState('');
  const [couponInput, setCouponInput] = useState('');
  const [appliedCouponCode, setAppliedCouponCode] = useState('');
  const [quote, setQuote] = useState(null);
  const [quoting, setQuoting] = useState(false);

  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [addressStreet, setAddressStreet] = useState('');
  const [addressNumber, setAddressNumber] = useState('');
  const [addressComplement, setAddressComplement] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('PIX');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [createdOrder, setCreatedOrder] = useState(null);
  const [pixCheckoutModalOrder, setPixCheckoutModalOrder] = useState(null);

  const chipsRef = useRef(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  function updateCategoryScrollButtons() {
    const el = chipsRef.current;
    if (!el) return;
    setCanScrollLeft(el.scrollLeft > 4);
    setCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
  }

  useEffect(() => {
    updateCategoryScrollButtons();
    window.addEventListener('resize', updateCategoryScrollButtons);
    return () => window.removeEventListener('resize', updateCategoryScrollButtons);
  }, [menuItems]);

  function scrollCategories(delta) {
    const el = chipsRef.current;
    if (!el) return;
    el.scrollBy({ left: delta, behavior: 'smooth' });
  }

  function handleChipsWheel(e) {
    const el = chipsRef.current;
    if (!el) return;
    if (el.scrollWidth > el.clientWidth && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      e.preventDefault();
      el.scrollLeft += e.deltaY;
    }
  }

  useEffect(() => {
    let active = true;
    async function loadInitial() {
      try {
        setLoading(true);
        const [menuRes, areasRes] = await Promise.all([
          api.getPublicMenu(),
          api.getPublicServiceAreas(),
        ]);
        if (!active) return;
        setMenuItems(menuRes.items || []);
        const areaList = areasRes.areas || [];
        setAreas(areaList);
        if (areaList.length > 0 && !selectedAreaId) {
          setSelectedAreaId(String(areaList[0].id));
        }
      } catch (err) {
        if (active) showToast(err.message, 'error');
      } finally {
        if (active) setLoading(false);
      }
    }
    loadInitial();
    return () => {
      active = false;
    };
  }, []);

  const categories = useMemo(() => {
    const unique = new Set(menuItems.map((i) => i.category));
    return ['Todos', ...unique];
  }, [menuItems]);

  const featuredItems = useMemo(() => {
    return menuItems.filter((i) => i.featured && i.available);
  }, [menuItems]);

  const filteredMenu = useMemo(() => {
    return menuItems.filter((item) => {
      if (category !== 'Todos' && item.category !== category) return false;
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        return (
          item.name.toLowerCase().includes(q) ||
          (item.description || '').toLowerCase().includes(q) ||
          (item.category || '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [menuItems, category, search]);

  const groupedByCategory = useMemo(() => {
    const map = new Map();
    for (const item of filteredMenu) {
      if (!map.has(item.category)) map.set(item.category, []);
      map.get(item.category).push(item);
    }
    return [...map.entries()];
  }, [filteredMenu]);

  const cartSubtotal = useMemo(() => {
    return cart.reduce((sum, item) => sum + Number(item.sale_price) * item.quantity, 0);
  }, [cart]);

  useEffect(() => {
    let cancelled = false;
    async function refreshQuote() {
      if (cart.length === 0) {
        setQuote(null);
        return;
      }
      try {
        setQuoting(true);
        const res = await api.quoteOrder({
          items: cart.map((c) => ({ menuItemId: c.id, quantity: c.quantity })),
          serviceAreaId: selectedAreaId ? Number(selectedAreaId) : null,
          couponCode: appliedCouponCode || undefined,
        });
        if (!cancelled) {
          setQuote(res);
          if (appliedCouponCode && res.couponError) {
            showToast(res.couponError, 'error');
            setAppliedCouponCode('');
          }
        }
      } catch (err) {
        if (!cancelled) showToast(err.message, 'error');
      } finally {
        if (!cancelled) setQuoting(false);
      }
    }
    refreshQuote();
    return () => {
      cancelled = true;
    };
  }, [cart, selectedAreaId, appliedCouponCode]);

  function addToCart(product, qty = 1) {
    if (!product.available) return;
    setCreatedOrder(null);
    setCart((prev) => {
      const existing = prev.find((i) => i.id === product.id);
      if (existing) {
        return prev.map((i) => (i.id === product.id ? { ...i, quantity: i.quantity + qty } : i));
      }
      return [...prev, { ...product, quantity: qty }];
    });
    showToast(`${qty}× ${product.name} adicionado à sacola!`, 'success');
  }

  function openProductModal(product) {
    if (!product.available) return;
    setSelectedProduct(product);
    setModalQty(1);
  }

  function updateQty(productId, delta) {
    setCart((prev) =>
      prev
        .map((i) => (i.id === productId ? { ...i, quantity: i.quantity + delta } : i))
        .filter((i) => i.quantity > 0)
    );
  }

  async function handleApplyCoupon(e) {
    e.preventDefault();
    const code = couponInput.trim().toUpperCase();
    if (!code) {
      setAppliedCouponCode('');
      return;
    }
    try {
      const res = await api.validateCoupon(code, cartSubtotal);
      setAppliedCouponCode(res.code);
      showToast(`Cupom ${res.code} aplicado! Desconto de ${formatBRL(res.discountAmount)}.`, 'success');
    } catch (err) {
      setAppliedCouponCode('');
      showToast(err.message, 'error');
    }
  }

  async function handleSubmitOrder(e) {
    e.preventDefault();
    if (cart.length === 0) {
      showToast('Sua sacola está vazia.', 'error');
      return;
    }
    if (!selectedAreaId) {
      showToast('Selecione o bairro de entrega.', 'error');
      return;
    }

    try {
      setSubmitting(true);
      const { order } = await api.createOrder({
        customerName,
        customerPhone,
        serviceAreaId: Number(selectedAreaId),
        addressStreet,
        addressNumber,
        addressComplement,
        paymentMethod,
        notes,
        couponCode: appliedCouponCode || undefined,
        items: cart.map((c) => ({ menuItemId: c.id, quantity: c.quantity })),
      });
      setCreatedOrder(order);
      if (order.pix) {
        setPixCheckoutModalOrder(order);
      }
      setCart([]);
      setAppliedCouponCode('');
      setCouponInput('');
      setNotes('');
      setMobileCartOpen(false);
      showToast(`Pedido ${order.order_code} enviado com sucesso!`, 'success');
      if (onOrderCreated) onOrderCreated(order.order_code);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setSubmitting(false);
    }
  }

  const cartCount = cart.reduce((sum, item) => sum + item.quantity, 0);
  const selectedArea = areas.find((a) => String(a.id) === String(selectedAreaId));
  const displaySubtotal = quote ? quote.subtotal : cartSubtotal;
  const displayFee = quote ? quote.deliveryFee : Number(selectedArea?.delivery_fee || 0);
  const displayDiscount = quote ? quote.discountAmount : 0;
  const displayTotal = quote
    ? quote.total
    : Math.max(0, cartSubtotal + displayFee - displayDiscount);

  const freeMin = selectedArea?.free_shipping_min_order
    ? Number(selectedArea.free_shipping_min_order)
    : null;
  const remainingForFreeShipping =
    freeMin !== null ? Math.max(0, freeMin - displaySubtotal) : null;
  const freeShippingPct =
    freeMin && freeMin > 0 ? Math.min(100, Math.round((displaySubtotal / freeMin) * 100)) : 0;

  return (
    <div>
      {/* Store Header estilo iFood */}
      <section className="store-hero">
        <div className="store-cover">
          {selectedArea && (
            <span className="store-cover-badge">
              🛵 {selectedArea.estimated_minutes}–{selectedArea.estimated_minutes + 10} min •{' '}
              {Number(selectedArea.delivery_fee) === 0
                ? 'Entrega Grátis'
                : `Entrega ${formatBRL(selectedArea.delivery_fee)}`}
            </span>
          )}
        </div>

        <div className="store-header-body">
          <div className="store-identity">
            <div className="store-avatar">🍰</div>
            <div>
              <h1 style={{ fontSize: '1.38rem' }}>Dociê Confeitaria Artesanal</h1>
              <div className="store-meta-row">
                <span className="open-dot">Aberto agora</span>
                <span>•</span>
                <span className="rating-star">★ 4.9</span>
                <span>•</span>
                <span>Doces & Sobremesas</span>
                {freeMin && (
                  <>
                    <span>•</span>
                    <span className="badge badge-green">
                      Entrega grátis acima de {formatBRL(freeMin)}
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>

          {areas.length > 0 && (
            <div className="neighborhood-quick-picker">
              <span style={{ fontSize: '0.84rem', color: 'var(--ink-muted)' }}>📍 Entregar em:</span>
              <select
                aria-label="Bairro de entrega"
                value={selectedAreaId}
                onChange={(e) => setSelectedAreaId(e.target.value)}
              >
                {areas.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.neighborhood} ({formatBRL(a.delivery_fee)})
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      </section>

      {createdOrder && (
        <div
          className="card"
          style={{ marginBottom: 22, borderColor: 'var(--green)', background: '#f0fdf4' }}
        >
          <div className="flex-between">
            <div>
              <span className="badge badge-green">✓ Pedido Recebido pela Loja</span>
              <h2 style={{ marginTop: 8 }}>Código: {createdOrder.order_code}</h2>
              <p className="muted" style={{ marginTop: 4 }}>
                Entrega em <strong>{createdOrder.neighborhood_snapshot}</strong> • Total:{' '}
                <strong>{formatBRL(createdOrder.total)}</strong> • Previsão:{' '}
                <strong>~{createdOrder.estimatedMinutes || 40} min</strong>
                {createdOrder.payment_method !== 'PIX' && (
                  <> • Pagamento na entrega ou retirada</>
                )}
              </p>
            </div>
            <button className="btn btn-secondary btn-sm" onClick={() => setCreatedOrder(null)}>
              Fechar
            </button>
          </div>
          {createdOrder.pix && (
            <PixPaymentCard
              pix={createdOrder.pix}
              title={`Pagamento PIX — Pedido ${createdOrder.order_code}`}
              showToast={showToast}
            />
          )}
        </div>
      )}

      <div className="store-layout">
        {/* Coluna do Cardápio */}
        <div>
          {/* Barra de Busca (mobile) + Categorias roláveis */}
          <div className="filter-bar">
            <input
              type="search"
              className="input filter-search"
              placeholder="Buscar no cardápio..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <div className="category-scroll-wrap">
              {canScrollLeft && (
                <button
                  type="button"
                  className="category-scroll-btn"
                  aria-label="Rolar categorias para a esquerda"
                  onClick={() => scrollCategories(-160)}
                >
                  ‹
                </button>
              )}
              <div
                ref={chipsRef}
                className="category-chips"
                onScroll={updateCategoryScrollButtons}
                onWheel={handleChipsWheel}
              >
                {categories.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    className={`chip ${category === cat ? 'active' : ''}`}
                    onClick={(e) => {
                      setCategory(cat);
                      e.currentTarget.scrollIntoView({
                        behavior: 'smooth',
                        inline: 'center',
                        block: 'nearest',
                      });
                    }}
                  >
                    {cat}
                  </button>
                ))}
              </div>
              {canScrollRight && (
                <button
                  type="button"
                  className="category-scroll-btn"
                  aria-label="Rolar categorias para a direita"
                  onClick={() => scrollCategories(160)}
                >
                  ›
                </button>
              )}
            </div>
          </div>

          {/* Destaques estilo iFood (exibido quando sem busca e em 'Todos') */}
          {!loading && category === 'Todos' && !search.trim() && featuredItems.length > 0 && (
            <section style={{ marginBottom: 24 }}>
              <div className="section-heading">
                <h2>🔥 Destaques da Casa</h2>
                <span className="muted">Mais pedidos</span>
              </div>
              <div className="highlights-grid">
                {featuredItems.map((item) => {
                  const visual = getCategoryVisual(item.category);
                  const inCart = cart.find((c) => c.id === item.id);
                  return (
                    <div
                      key={item.id}
                      className="highlight-card"
                      onClick={() => openProductModal(item)}
                    >
                      <div className="highlight-thumb" style={{ background: visual.bg }}>
                        {item.image_url ? (
                          <img
                            src={resolveAssetUrl(item.image_url)}
                            alt={item.name}
                            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                          />
                        ) : (
                          <span>{visual.icon}</span>
                        )}
                        {inCart ? (
                          <span className="quick-qty-badge">{inCart.quantity}×</span>
                        ) : (
                          <button
                            type="button"
                            className="quick-add-btn"
                            aria-label={`Adicionar ${item.name}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              addToCart(item, 1);
                            }}
                          >
                            +
                          </button>
                        )}
                      </div>
                      <div className="highlight-body">
                        <div className="product-title">{item.name}</div>
                        <div className="product-price">{formatBRL(item.sale_price)}</div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Cardápio agrupado por Categoria */}
          {loading ? (
            <div className="card">Carregando cardápio...</div>
          ) : groupedByCategory.length === 0 ? (
            <div className="card">Nenhum item encontrado com esse filtro.</div>
          ) : (
            groupedByCategory.map(([catName, items]) => (
              <section key={catName} className="category-section">
                <div className="section-heading">
                  <h2>{catName}</h2>
                  <span className="muted">{items.length} {items.length === 1 ? 'opção' : 'opções'}</span>
                </div>

                <div className="menu-grid">
                  {items.map((item) => {
                    const inCart = cart.find((c) => c.id === item.id);
                    const visual = getCategoryVisual(item.category);
                    return (
                      <article
                        key={item.id}
                        className={`product-card ${!item.available ? 'unavailable' : ''}`}
                        onClick={() => openProductModal(item)}
                      >
                        <div className="product-info">
                          <div>
                            <div className="product-title">{item.name}</div>
                            <p className="product-desc" style={{ marginTop: 4 }}>
                              {item.description || 'Preparado artesanalmente com ingredientes selecionados.'}
                            </p>
                          </div>
                          <div className="flex-gap">
                            <span className="product-price">{formatBRL(item.sale_price)}</span>
                            {!item.available ? (
                              <span className="badge badge-red">Esgotado</span>
                            ) : Number(item.prepared_quantity || 0) > 0 ? (
                              <span
                                className={`badge ${
                                  Number(item.prepared_quantity) <= 3 ? 'badge-amber' : 'badge-green'
                                }`}
                              >
                                {Number(item.prepared_quantity) <= 3
                                  ? `Últimas ${item.prepared_quantity} un.`
                                  : `${item.prepared_quantity} prontos`}
                              </span>
                            ) : (
                              <span className="badge badge-neutral">Sob encomenda</span>
                            )}
                          </div>
                        </div>

                        <div className="product-media" style={{ background: visual.bg }}>
                          {item.image_url ? (
                            <img src={resolveAssetUrl(item.image_url)} alt={item.name} />
                          ) : (
                            <span>{visual.icon}</span>
                          )}
                          {item.available && (
                            inCart ? (
                              <button
                                type="button"
                                className="quick-qty-badge"
                                style={{ border: 'none', cursor: 'pointer' }}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  addToCart(item, 1);
                                }}
                              >
                                {inCart.quantity} +
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="quick-add-btn"
                                aria-label={`Adicionar ${item.name}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  addToCart(item, 1);
                                }}
                              >
                                +
                              </button>
                            )
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
              </section>
            ))
          )}
        </div>

        {/* Sacola / Checkout estilo iFood */}
        {mobileCartOpen && (
          <div className="mobile-cart-backdrop" onClick={() => setMobileCartOpen(false)} />
        )}
        <aside className={`card cart-panel ${mobileCartOpen ? 'mobile-open' : ''}`}>
          <div className="flex-between" style={{ marginBottom: 12 }}>
            <div>
              <h2>Sua Sacola</h2>
              {selectedArea && (
                <div className="muted">Entrega em {selectedArea.neighborhood}</div>
              )}
            </div>
            <div className="flex-gap">
              {cart.length > 0 && (
                <button className="btn btn-ghost btn-sm" onClick={() => setCart([])}>
                  Limpar
                </button>
              )}
              <button
                type="button"
                className="btn btn-secondary btn-sm mobile-only-btn"
                onClick={() => setMobileCartOpen(false)}
              >
                Fechar
              </button>
            </div>
          </div>

          {cart.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '26px 10px' }}>
              <div style={{ fontSize: '2.4rem', marginBottom: 8 }}>🛍️</div>
              <strong>Sua sacola está vazia</strong>
              <p className="muted" style={{ marginTop: 4 }}>
                Adicione doces do cardápio para calcular o frete do seu bairro e aplicar cupons.
              </p>
            </div>
          ) : (
            <div>
              {/* Barra de Progresso de Entrega Grátis */}
              {freeMin !== null && (
                <div className="shipping-progress">
                  {remainingForFreeShipping === 0 ? (
                    <strong>🎉 Você ganhou Entrega Grátis em {selectedArea.neighborhood}!</strong>
                  ) : (
                    <span>
                      Faltam <strong>{formatBRL(remainingForFreeShipping)}</strong> para{' '}
                      <strong>Entrega Grátis</strong> em {selectedArea.neighborhood}
                    </span>
                  )}
                  <div className="shipping-progress-track">
                    <div
                      className="shipping-progress-fill"
                      style={{ width: `${freeShippingPct}%` }}
                    />
                  </div>
                </div>
              )}

              {cart.map((item) => (
                <div key={item.id} className="cart-item">
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: '0.92rem' }}>{item.name}</div>
                    <div className="muted">
                      {formatBRL(Number(item.sale_price) * item.quantity)}
                    </div>
                  </div>
                  <div className="qty-control">
                    <button type="button" onClick={() => updateQty(item.id, -1)}>
                      {item.quantity === 1 ? '🗑' : '−'}
                    </button>
                    <span style={{ fontWeight: 700, minWidth: 18, textAlign: 'center' }}>
                      {item.quantity}
                    </span>
                    <button type="button" onClick={() => updateQty(item.id, 1)}>
                      +
                    </button>
                  </div>
                </div>
              ))}

              {/* Bairro de entrega */}
              <div className="field" style={{ marginTop: 14 }}>
                <label>Bairro para Entrega</label>
                <select
                  className="input"
                  value={selectedAreaId}
                  onChange={(e) => setSelectedAreaId(e.target.value)}
                >
                  <option value="">Selecione o bairro...</option>
                  {areas.map((area) => (
                    <option key={area.id} value={area.id}>
                      {area.neighborhood} — {formatBRL(area.delivery_fee)} ({area.estimated_minutes} min)
                    </option>
                  ))}
                </select>
              </div>

              {/* Cupom */}
              <form onSubmit={handleApplyCoupon} style={{ marginTop: 12 }}>
                <div className="field">
                  <label>Cupom de Desconto</label>
                  <div className="flex-gap">
                    <input
                      className="input"
                      style={{ flex: 1, textTransform: 'uppercase' }}
                      placeholder="Digite seu cupom (ex: DOCIE10)"
                      value={couponInput}
                      onChange={(e) => setCouponInput(e.target.value)}
                    />
                    <button type="submit" className="btn btn-secondary">
                      Aplicar
                    </button>
                  </div>
                </div>
                {appliedCouponCode && (
                  <div className="coupon-ticket">
                    <span>🎟️ {appliedCouponCode} (−{formatBRL(displayDiscount)})</span>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      style={{ padding: '2px 6px', color: 'var(--green)' }}
                      onClick={() => {
                        setAppliedCouponCode('');
                        setCouponInput('');
                      }}
                    >
                      Remover
                    </button>
                  </div>
                )}
              </form>

              {/* Resumo financeiro */}
              <div className="summary-rows">
                <div className="summary-row">
                  <span>Subtotal</span>
                  <span>{formatBRL(displaySubtotal)}</span>
                </div>
                <div className="summary-row">
                  <span>Taxa de entrega</span>
                  <span>
                    {quote?.freeShippingApplied ? (
                      <span className="badge badge-green">Grátis</span>
                    ) : (
                      formatBRL(displayFee)
                    )}
                  </span>
                </div>
                {displayDiscount > 0 && (
                  <div className="summary-row" style={{ color: 'var(--green)', fontWeight: 600 }}>
                    <span>Desconto ({appliedCouponCode})</span>
                    <span>− {formatBRL(displayDiscount)}</span>
                  </div>
                )}
                <div className="summary-row total">
                  <span>Total</span>
                  <span>{quoting ? '...' : formatBRL(displayTotal)}</span>
                </div>
              </div>

              {/* Checkout */}
              <form
                onSubmit={handleSubmitOrder}
                style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
              >
                <div className="field">
                  <label>Seu Nome *</label>
                  <input
                    className="input"
                    required
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    placeholder="Nome completo"
                  />
                </div>
                <div className="field">
                  <label>WhatsApp / Telefone *</label>
                  <input
                    className="input"
                    required
                    value={customerPhone}
                    onChange={(e) => setCustomerPhone(e.target.value)}
                    placeholder="(11) 99999-9999"
                  />
                </div>
                <div className="form-grid">
                  <div className="field">
                    <label>Rua / Avenida *</label>
                    <input
                      className="input"
                      required
                      value={addressStreet}
                      onChange={(e) => setAddressStreet(e.target.value)}
                      placeholder="Rua das Flores"
                    />
                  </div>
                  <div className="field">
                    <label>Número *</label>
                    <input
                      className="input"
                      required
                      value={addressNumber}
                      onChange={(e) => setAddressNumber(e.target.value)}
                      placeholder="123"
                    />
                  </div>
                </div>
                <div className="field">
                  <label>Complemento / Referência</label>
                  <input
                    className="input"
                    value={addressComplement}
                    onChange={(e) => setAddressComplement(e.target.value)}
                    placeholder="Apto 42, Bloco B"
                  />
                </div>

                <div className="field">
                  <label>Forma de Pagamento</label>
                  <div className="payment-chips">
                    {[
                      { id: 'PIX', label: '⚡ PIX' },
                      { id: 'CARTAO_ENTREGA', label: '💳 Cartão' },
                      { id: 'DINHEIRO', label: '💵 Dinheiro' },
                    ].map((pm) => (
                      <button
                        key={pm.id}
                        type="button"
                        className={`payment-chip ${paymentMethod === pm.id ? 'active' : ''}`}
                        onClick={() => setPaymentMethod(pm.id)}
                      >
                        {pm.label}
                      </button>
                    ))}
                  </div>
                  <div className="muted" style={{ marginTop: 4, fontSize: '0.8rem' }}>
                    {paymentMethod === 'PIX'
                      ? '⚡ O QR Code e a Chave PIX serão gerados na próxima etapa ao concluir o pedido.'
                      : 'Pagamento tratado na entrega ou retirada.'}
                  </div>
                </div>

                <div className="field">
                  <label>Observações do pedido</label>
                  <input
                    className="input"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Ex: tocar interfone, troco para 100"
                  />
                </div>

                <button
                  type="submit"
                  className="btn btn-primary"
                  style={{ marginTop: 6, padding: '13px 16px', fontSize: '0.98rem' }}
                  disabled={submitting || !selectedAreaId}
                >
                  {submitting
                    ? 'Enviando pedido...'
                    : paymentMethod === 'PIX'
                    ? `Continuar para Pagamento PIX • ${formatBRL(displayTotal)}`
                    : `Fazer Pedido • ${formatBRL(displayTotal)}`}
                </button>
              </form>
            </div>
          )}
        </aside>
      </div>

      {/* Modal de Detalhes do Produto estilo iFood */}
      {selectedProduct && (
        <div className="modal-backdrop" onClick={() => setSelectedProduct(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="flex-between" style={{ marginBottom: 14 }}>
              <span className="badge badge-neutral">{selectedProduct.category}</span>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setSelectedProduct(null)}
              >
                ✕
              </button>
            </div>

            <div
              style={{
                height: 160,
                borderRadius: 14,
                background: getCategoryVisual(selectedProduct.category).bg,
                display: 'grid',
                placeItems: 'center',
                fontSize: '4rem',
                marginBottom: 16,
                overflow: 'hidden',
              }}
            >
              {selectedProduct.image_url ? (
                <img
                  src={resolveAssetUrl(selectedProduct.image_url)}
                  alt={selectedProduct.name}
                  style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                />
              ) : (
                <span>{getCategoryVisual(selectedProduct.category).icon}</span>
              )}
            </div>

            <h2>{selectedProduct.name}</h2>
            <p className="muted" style={{ marginTop: 8, fontSize: '0.92rem' }}>
              {selectedProduct.description || 'Preparado artesanalmente com ingredientes selecionados.'}
            </p>
            <div
              style={{
                fontSize: '1.3rem',
                fontWeight: 800,
                color: 'var(--ink)',
                marginTop: 12,
              }}
            >
              {formatBRL(selectedProduct.sale_price)}
            </div>

            <div className="flex-between" style={{ marginTop: 22, gap: 12 }}>
              <div className="qty-control" style={{ padding: '4px 10px' }}>
                <button
                  type="button"
                  onClick={() => setModalQty((q) => Math.max(1, q - 1))}
                >
                  −
                </button>
                <span style={{ fontWeight: 800, minWidth: 24, textAlign: 'center' }}>
                  {modalQty}
                </span>
                <button type="button" onClick={() => setModalQty((q) => q + 1)}>
                  +
                </button>
              </div>

              <button
                type="button"
                className="btn btn-primary"
                style={{ flex: 1, padding: '12px 18px' }}
                onClick={() => {
                  addToCart(selectedProduct, modalQty);
                  setSelectedProduct(null);
                }}
              >
                Adicionar • {formatBRL(Number(selectedProduct.sale_price) * modalQty)}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Etapa 2: Modal de Pagamento PIX (somente quando o pagamento for PIX) */}
      {pixCheckoutModalOrder?.pix && (
        <div className="modal-backdrop" onClick={() => setPixCheckoutModalOrder(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="flex-between" style={{ marginBottom: 8 }}>
              <div>
                <span className="badge badge-green">Etapa 2 de 2 • Pagamento via PIX</span>
                <h2 style={{ marginTop: 6 }}>Pedido {pixCheckoutModalOrder.order_code}</h2>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setPixCheckoutModalOrder(null)}
              >
                ✕
              </button>
            </div>
            <p className="muted">
              Realize o pagamento usando o QR Code, a Chave PIX ou o PIX Copia e Cola abaixo para confirmar sua entrega em{' '}
              <strong>{pixCheckoutModalOrder.neighborhood_snapshot}</strong>.
            </p>
            <PixPaymentCard
              pix={pixCheckoutModalOrder.pix}
              showKey={true}
              title={`Pagamento PIX — Pedido ${pixCheckoutModalOrder.order_code}`}
              showToast={showToast}
            />
            <div style={{ marginTop: 16, display: 'flex', justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setPixCheckoutModalOrder(null)}
              >
                Já realizei o PIX / Concluir
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Barra fixa inferior mobile estilo iFood */}
      {cartCount > 0 && !mobileCartOpen && (
        <button
          type="button"
          className="mobile-cart-bar"
          onClick={() => setMobileCartOpen(true)}
        >
          <span style={{ fontWeight: 700 }}>
            🛍️ Ver sacola ({cartCount} {cartCount === 1 ? 'item' : 'itens'})
          </span>
          <span style={{ fontWeight: 800, fontSize: '1rem' }}>{formatBRL(displayTotal)}</span>
        </button>
      )}
    </div>
  );
}
