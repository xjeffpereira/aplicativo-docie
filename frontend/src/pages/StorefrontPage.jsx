import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, resolveAssetUrl } from '../api/client.js';
import {
  BagIcon,
  BanknoteIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  CreditCardIcon,
  MapPinIcon,
  MinusIcon,
  PatisserieMark,
  PlusIcon,
  QrCodeIcon,
  TicketIcon,
  TrashIcon,
} from '../components/Icons.jsx';
import { PixPaymentCard } from '../components/PixPaymentCard.jsx';
import { formatBRL } from '../utils/format.js';
import { DEFAULT_STORE_PROFILE, STORE_TYPE_META } from '../utils/storeThemes.js';

function getCategoryVisual(category = '') {
  const key = category.toLowerCase();
  if (key.includes('brigadeiro')) {
    return { bg: '#F2ECE7', label: category || 'Brigadeiros' };
  }
  if (key.includes('bolo')) {
    return { bg: '#F6EEF0', label: category || 'Bolos' };
  }
  if (key.includes('brownie')) {
    return { bg: '#EFEAE5', label: category || 'Brownies' };
  }
  if (key.includes('torta')) {
    return { bg: '#EEF3EF', label: category || 'Tortas' };
  }
  if (key.includes('sobremesa') || key.includes('morango')) {
    return { bg: '#F7EFF1', label: category || 'Sobremesas' };
  }
  return { bg: '#F3F1EF', label: category || 'Confeitaria' };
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
  storeProfile = DEFAULT_STORE_PROFILE,
}) {
  const typeMeta = STORE_TYPE_META[storeProfile?.store_type] || STORE_TYPE_META.CONFEITARIA;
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

  useEffect(() => {
    const el = chipsRef.current;
    if (!el) return;
    function onWheel(e) {
      if (el.scrollWidth > el.clientWidth && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        el.scrollLeft += e.deltaY;
      }
    }
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  useEffect(() => {
    if (!mobileCartOpen && !selectedProduct && !pixCheckoutModalOrder) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [mobileCartOpen, selectedProduct, pixCheckoutModalOrder]);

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
    showToast(`${qty}× ${product.name} adicionado à sacola.`, 'success');
  }

  function openProductModal(product) {
    if (!product.available) return;
    setSelectedProduct(product);
    setModalQty(1);
  }

  function handleCardKeyDown(e, item) {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openProductModal(item);
    }
  }

  useEffect(() => {
    if (!selectedProduct && !pixCheckoutModalOrder && !mobileCartOpen) return;
    function handleEscape(e) {
      if (e.key !== 'Escape') return;
      if (pixCheckoutModalOrder) {
        setPixCheckoutModalOrder(null);
      } else if (selectedProduct) {
        setSelectedProduct(null);
      } else if (mobileCartOpen) {
        setMobileCartOpen(false);
      }
    }
    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [selectedProduct, pixCheckoutModalOrder, mobileCartOpen, setMobileCartOpen]);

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
      showToast(`Cupom ${res.code} aplicado: desconto de ${formatBRL(res.discountAmount)}.`, 'success');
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
      showToast(`Pedido ${order.order_code} enviado com sucesso.`, 'success');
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
    <div className="vitrine-reveal">
      <section className="store-masthead">
        <div className="store-masthead-inner">
          <div className="store-masthead-copy">
            <h1 className="store-title">
              {storeProfile?.store_name || DEFAULT_STORE_PROFILE.store_name}
            </h1>
            <p className="store-subtitle">
              {storeProfile?.store_description || typeMeta.description}
            </p>
            <div className="store-meta-list">
              <span className="open-dot">Aberto agora</span>
              {selectedArea && (
                <>
                  <span className="meta-divider" aria-hidden="true" />
                  <span className="tabular">
                    Entrega em {selectedArea.estimated_minutes} a {selectedArea.estimated_minutes + 10} min
                  </span>
                  <span className="meta-divider" aria-hidden="true" />
                  <span className="tabular">
                    {Number(selectedArea.delivery_fee) === 0
                      ? 'Frete grátis'
                      : `Frete ${formatBRL(selectedArea.delivery_fee)}`}
                  </span>
                </>
              )}
              {freeMin && (
                <>
                  <span className="meta-divider" aria-hidden="true" />
                  <span className="badge badge-green">
                    Entrega grátis acima de {formatBRL(freeMin)}
                  </span>
                </>
              )}
            </div>
          </div>

          {areas.length > 0 && (
            <label className="neighborhood-picker">
              <MapPinIcon size={16} />
              <span>Entregar em</span>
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
            </label>
          )}
        </div>
      </section>

      {createdOrder && (
        <div className="card order-confirmed-card">
          <div className="flex-between">
            <div>
              <span className="badge badge-green">
                <CheckIcon size={13} />
                Pedido confirmado pela loja
              </span>
              <h2 style={{ marginTop: 10, fontSize: '1.65rem' }}>
                Código {createdOrder.order_code}
              </h2>
              <div className="order-confirmed-meta tabular">
                <span>
                  Entrega em <strong>{createdOrder.neighborhood_snapshot}</strong>
                </span>
                <span>
                  Total <strong>{formatBRL(createdOrder.total)}</strong>
                </span>
                <span>
                  Previsão aproximada <strong>{createdOrder.estimatedMinutes || 40} min</strong>
                </span>
                {createdOrder.payment_method !== 'PIX' && (
                  <span>Pagamento na entrega ou retirada</span>
                )}
              </div>
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setCreatedOrder(null)}
            >
              Fechar
            </button>
          </div>
          {createdOrder.pix && (
            <PixPaymentCard
              pix={createdOrder.pix}
              title={`Pagamento PIX do pedido ${createdOrder.order_code}`}
              showToast={showToast}
            />
          )}
        </div>
      )}

      <div className="store-layout">
        <div>
          <div className="filter-bar">
            <input
              type="search"
              aria-label="Buscar no cardápio"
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
                  <ChevronLeftIcon size={16} />
                </button>
              )}
              <div
                ref={chipsRef}
                className="category-chips"
                onScroll={updateCategoryScrollButtons}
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
                  <ChevronRightIcon size={16} />
                </button>
              )}
            </div>
          </div>

          {!loading && category === 'Todos' && !search.trim() && featuredItems.length > 0 && (
            <section className="highlights-section">
              <div className="section-heading">
                <h2>Destaques da casa</h2>
                <span className="muted">Seleção do ateliê</span>
              </div>
              <div className="highlights-grid">
                {featuredItems.map((item) => {
                  const visual = getCategoryVisual(item.category);
                  const inCart = cart.find((c) => c.id === item.id);
                  return (
                    <article
                      key={item.id}
                      className="highlight-card"
                      role="button"
                      tabIndex={item.available ? 0 : -1}
                      aria-label={`Ver detalhes de ${item.name}`}
                      onClick={() => openProductModal(item)}
                      onKeyDown={(e) => handleCardKeyDown(e, item)}
                    >
                      <div className="highlight-media" style={{ background: visual.bg }}>
                        {item.image_url ? (
                          <img src={resolveAssetUrl(item.image_url)} alt={item.name} />
                        ) : (
                          <div className="media-placeholder">
                            <PatisserieMark size={34} />
                            <span className="media-placeholder-caption">{visual.label}</span>
                          </div>
                        )}
                        {inCart ? (
                          <button
                            type="button"
                            className="quick-qty-badge"
                            aria-label={`Adicionar mais ${item.name}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              addToCart(item, 1);
                            }}
                          >
                            {inCart.quantity}×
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
                            <PlusIcon size={16} />
                          </button>
                        )}
                      </div>
                      <div className="highlight-body">
                        <div className="product-title">{item.name}</div>
                        <div className="product-price">{formatBRL(item.sale_price)}</div>
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>
          )}

          {loading ? (
            <div className="card">Carregando cardápio...</div>
          ) : groupedByCategory.length === 0 ? (
            <div className="card">
              Nenhum doce encontrado para este filtro. Tente outro termo ou limpe a busca.
            </div>
          ) : (
            groupedByCategory.map(([catName, items]) => (
              <section key={catName} className="category-section">
                <div className="section-heading">
                  <h2>{catName}</h2>
                  <span className="muted tabular">
                    {items.length} {items.length === 1 ? 'opção' : 'opções'}
                  </span>
                </div>

                <div className="menu-grid">
                  {items.map((item) => {
                    const inCart = cart.find((c) => c.id === item.id);
                    const visual = getCategoryVisual(item.category);
                    return (
                      <article
                        key={item.id}
                        className={`product-card ${!item.available ? 'unavailable' : ''}`}
                        role="button"
                        tabIndex={item.available ? 0 : -1}
                        aria-disabled={!item.available}
                        aria-label={`Ver detalhes de ${item.name}`}
                        onClick={() => openProductModal(item)}
                        onKeyDown={(e) => handleCardKeyDown(e, item)}
                      >
                        <div className="product-media" style={{ background: visual.bg }}>
                          {item.image_url ? (
                            <img src={resolveAssetUrl(item.image_url)} alt={item.name} />
                          ) : (
                            <div className="media-placeholder">
                              <PatisserieMark size={38} />
                              <span className="media-placeholder-caption">{visual.label}</span>
                            </div>
                          )}

                          {item.available &&
                            (inCart ? (
                              <button
                                type="button"
                                className="quick-qty-badge"
                                aria-label={`Adicionar mais ${item.name}`}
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
                                <PlusIcon size={16} />
                              </button>
                            ))}
                        </div>

                        <div className="product-body">
                          <div>
                            <div className="product-title">{item.name}</div>
                            <p className="product-desc">
                              {item.description ||
                                'Preparado artesanalmente com ingredientes selecionados.'}
                            </p>
                          </div>

                          <div className="product-footer">
                            <span className="product-price">{formatBRL(item.sale_price)}</span>
                            {!item.available ? (
                              <span className="badge badge-red">Esgotado</span>
                            ) : Number(item.prepared_quantity || 0) > 0 ? (
                              <span
                                className={`badge ${
                                  Number(item.prepared_quantity) <= 3
                                    ? 'badge-amber'
                                    : 'badge-green'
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
                      </article>
                    );
                  })}
                </div>
              </section>
            ))
          )}
        </div>

        {mobileCartOpen && (
          <div className="mobile-cart-backdrop" onClick={() => setMobileCartOpen(false)} />
        )}

        <aside
          className={`card cart-panel ${mobileCartOpen ? 'mobile-open' : ''}`}
          aria-label="Sacola de compras"
        >
          <div className="cart-panel-header">
            <div className="flex-between">
              <div>
                <h2 style={{ fontSize: '1.5rem' }}>Sua sacola</h2>
                {selectedArea && (
                  <div className="muted">Entrega em {selectedArea.neighborhood}</div>
                )}
              </div>
              <div className="flex-gap">
                {cart.length > 0 && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setCart([])}
                  >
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
          </div>

          {cart.length === 0 ? (
            <div className="cart-empty">
              <div className="cart-empty-icon">
                <BagIcon size={20} />
              </div>
              <strong style={{ color: 'var(--ink)' }}>Sua sacola está vazia</strong>
              <p className="muted" style={{ marginTop: 6 }}>
                {typeMeta.emptyBagText}
              </p>
            </div>
          ) : (
            <div>
              {freeMin !== null && (
                <div className="shipping-progress">
                  {remainingForFreeShipping === 0 ? (
                    <strong>Entrega grátis liberada para {selectedArea.neighborhood}.</strong>
                  ) : (
                    <span>
                      Faltam <strong className="tabular">{formatBRL(remainingForFreeShipping)}</strong> para{' '}
                      <strong>entrega grátis</strong> em {selectedArea.neighborhood}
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
                    <div style={{ fontWeight: 600, fontSize: '0.9rem' }}>{item.name}</div>
                    <div className="muted tabular">
                      {formatBRL(Number(item.sale_price) * item.quantity)}
                    </div>
                  </div>
                  <div className="qty-control">
                    <button
                      type="button"
                      aria-label={`Diminuir quantidade de ${item.name}`}
                      onClick={() => updateQty(item.id, -1)}
                    >
                      {item.quantity === 1 ? <TrashIcon size={14} /> : <MinusIcon size={14} />}
                    </button>
                    <span className="qty-value">{item.quantity}</span>
                    <button
                      type="button"
                      aria-label={`Aumentar quantidade de ${item.name}`}
                      onClick={() => updateQty(item.id, 1)}
                    >
                      <PlusIcon size={14} />
                    </button>
                  </div>
                </div>
              ))}

              <div className="field" style={{ marginTop: 14 }}>
                <label>Bairro para entrega</label>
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

              <form onSubmit={handleApplyCoupon} style={{ marginTop: 12 }}>
                <div className="field">
                  <label>Cupom de desconto</label>
                  <div className="flex-gap">
                    <input
                      className="input"
                      style={{ flex: 1, textTransform: 'uppercase' }}
                      placeholder="Ex: DOCIE10"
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
                    <span className="flex-gap tabular">
                      <TicketIcon size={15} />
                      {appliedCouponCode} (−{formatBRL(displayDiscount)})
                    </span>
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

              <form
                onSubmit={handleSubmitOrder}
                style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
              >
                <div className="field">
                  <label>Seu nome *</label>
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
                  <label>Forma de pagamento</label>
                  <div className="payment-chips">
                    {[
                      { id: 'PIX', label: 'PIX', Icon: QrCodeIcon },
                      { id: 'CARTAO_ENTREGA', label: 'Cartão', Icon: CreditCardIcon },
                      { id: 'DINHEIRO', label: 'Dinheiro', Icon: BanknoteIcon },
                    ].map(({ id, label, Icon }) => (
                      <button
                        key={id}
                        type="button"
                        className={`payment-chip ${paymentMethod === id ? 'active' : ''}`}
                        onClick={() => setPaymentMethod(id)}
                      >
                        <Icon size={15} />
                        <span>{label}</span>
                      </button>
                    ))}
                  </div>
                  <div className="muted" style={{ marginTop: 4, fontSize: '0.8rem' }}>
                    {paymentMethod === 'PIX'
                      ? 'O QR Code e a Chave PIX serão gerados na etapa seguinte.'
                      : 'Pagamento realizado na entrega ou retirada.'}
                  </div>
                </div>

                <div className="field">
                  <label>Observações</label>
                  <input
                    className="input"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Ex: tocar interfone, troco para 100"
                  />
                </div>

                <button
                  type="submit"
                  className="btn btn-primary tabular"
                  style={{ marginTop: 6, padding: '13px 16px', fontSize: '0.94rem' }}
                  disabled={submitting || !selectedAreaId}
                >
                  {submitting
                    ? 'Enviando pedido...'
                    : paymentMethod === 'PIX'
                    ? `Continuar para PIX (${formatBRL(displayTotal)})`
                    : `Finalizar pedido (${formatBRL(displayTotal)})`}
                </button>
              </form>
            </div>
          )}
        </aside>
      </div>

      {selectedProduct && (
        <div className="modal-backdrop" onClick={() => setSelectedProduct(null)}>
          <div
            className="modal-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="product-modal-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="modal-media-hero"
              style={{ background: getCategoryVisual(selectedProduct.category).bg }}
            >
              {selectedProduct.image_url ? (
                <img
                  src={resolveAssetUrl(selectedProduct.image_url)}
                  alt={selectedProduct.name}
                />
              ) : (
                <div className="media-placeholder">
                  <PatisserieMark size={48} />
                  <span className="media-placeholder-caption">
                    {selectedProduct.category}
                  </span>
                </div>
              )}
              <button
                type="button"
                aria-label="Fechar detalhes do produto"
                className="modal-close-floating"
                onClick={() => setSelectedProduct(null)}
              >
                <CloseIcon size={16} />
              </button>
            </div>

            <span className="badge badge-neutral">{selectedProduct.category}</span>
            <h2 id="product-modal-title" style={{ marginTop: 10, fontSize: '1.7rem' }}>
              {selectedProduct.name}
            </h2>
            <p className="muted" style={{ marginTop: 8, fontSize: '0.92rem' }}>
              {selectedProduct.description ||
                'Preparado artesanalmente com ingredientes selecionados.'}
            </p>
            <div
              className="tabular"
              style={{
                fontSize: '1.28rem',
                fontWeight: 700,
                color: 'var(--ink)',
                marginTop: 14,
              }}
            >
              {formatBRL(selectedProduct.sale_price)}
            </div>

            <div className="flex-between modal-actions-row">
              <div className="qty-control" style={{ padding: '4px 8px' }}>
                <button
                  type="button"
                  aria-label="Diminuir quantidade"
                  onClick={() => setModalQty((q) => Math.max(1, q - 1))}
                >
                  <MinusIcon size={15} />
                </button>
                <span className="qty-value">{modalQty}</span>
                <button
                  type="button"
                  aria-label="Aumentar quantidade"
                  onClick={() => setModalQty((q) => q + 1)}
                >
                  <PlusIcon size={15} />
                </button>
              </div>

              <button
                type="button"
                className="btn btn-primary tabular modal-add-btn"
                onClick={() => {
                  addToCart(selectedProduct, modalQty);
                  setSelectedProduct(null);
                }}
              >
                Adicionar à sacola ({formatBRL(Number(selectedProduct.sale_price) * modalQty)})
              </button>
            </div>
          </div>
        </div>
      )}

      {pixCheckoutModalOrder?.pix && (
        <div className="modal-backdrop" onClick={() => setPixCheckoutModalOrder(null)}>
          <div
            className="modal-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="pix-modal-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex-between" style={{ marginBottom: 8 }}>
              <div>
                <span className="badge badge-green">Etapa 2 de 2 — Pagamento via PIX</span>
                <h2 id="pix-modal-title" style={{ marginTop: 8, fontSize: '1.55rem' }}>
                  Pedido {pixCheckoutModalOrder.order_code}
                </h2>
              </div>
              <button
                type="button"
                aria-label="Fechar pagamento PIX"
                className="btn btn-ghost btn-sm"
                onClick={() => setPixCheckoutModalOrder(null)}
              >
                <CloseIcon size={16} />
              </button>
            </div>
            <p className="muted">
              Realize o pagamento usando o QR Code, a Chave PIX ou o PIX Copia e Cola abaixo para confirmar sua entrega em{' '}
              <strong>{pixCheckoutModalOrder.neighborhood_snapshot}</strong>.
            </p>
            <PixPaymentCard
              pix={pixCheckoutModalOrder.pix}
              showKey={true}
              title={`Pagamento PIX do pedido ${pixCheckoutModalOrder.order_code}`}
              showToast={showToast}
            />
            <div style={{ marginTop: 18, display: 'flex', justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setPixCheckoutModalOrder(null)}
              >
                Concluir pagamento PIX
              </button>
            </div>
          </div>
        </div>
      )}

      {cartCount > 0 && !mobileCartOpen && (
        <button
          type="button"
          className="mobile-cart-bar"
          onClick={() => setMobileCartOpen(true)}
        >
          <span className="flex-gap" style={{ fontWeight: 600 }}>
            <BagIcon size={17} />
            <span>
              Ver sacola ({cartCount} {cartCount === 1 ? 'item' : 'itens'})
            </span>
          </span>
          <span style={{ fontWeight: 700, fontSize: '0.98rem' }}>{formatBRL(displayTotal)}</span>
        </button>
      )}
    </div>
  );
}
