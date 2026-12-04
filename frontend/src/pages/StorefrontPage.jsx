import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api/client.js';
import { formatBRL } from '../utils/format.js';

export function StorefrontPage({ cart, setCart, onOrderCreated, showToast }) {
  const [menuItems, setMenuItems] = useState([]);
  const [areas, setAreas] = useState([]);
  const [loading, setLoading] = useState(true);

  const [category, setCategory] = useState('Todos');
  const [search, setSearch] = useState('');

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
  const [mobileCartOpen, setMobileCartOpen] = useState(false);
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

  const filteredMenu = useMemo(() => {
    return menuItems.filter((item) => {
      if (category !== 'Todos' && item.category !== category) return false;
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        return (
          item.name.toLowerCase().includes(q) ||
          (item.description || '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [menuItems, category, search]);

  const cartSubtotal = useMemo(() => {
    return cart.reduce((sum, item) => sum + Number(item.sale_price) * item.quantity, 0);
  }, [cart]);

  // Recalculate server quote whenever cart, neighborhood, or applied coupon changes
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

  function addToCart(product) {
    if (!product.available) return;
    setCreatedOrder(null);
    setCart((prev) => {
      const existing = prev.find((i) => i.id === product.id);
      if (existing) {
        return prev.map((i) => (i.id === product.id ? { ...i, quantity: i.quantity + 1 } : i));
      }
      return [...prev, { ...product, quantity: 1 }];
    });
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
      showToast('Adicione pelo menos um item ao carrinho.', 'error');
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

  return (
    <div>
      <section className="hero-banner">
        <div>
          <h1>Cardápio Artesanal & Pedido Online</h1>
          <p>
            Escolha seus doces favoritos, selecione seu bairro para calcular o frete na hora e aplique
            cupons promocionais no carrinho.
          </p>
        </div>
        {areas.length > 0 && (
          <div className="badge badge-amber" style={{ fontSize: '0.88rem', padding: '8px 14px' }}>
            Atendemos {areas.length} bairro(s) com entrega calculada automaticamente
          </div>
        )}
      </section>

      {createdOrder && (
        <div className="card" style={{ marginBottom: 22, borderColor: 'var(--green)', background: '#f0fdfa' }}>
          <div className="flex-between">
            <div>
              <span className="badge badge-green">Pedido Confirmado</span>
              <h2 style={{ marginTop: 8 }}>Código do pedido: {createdOrder.order_code}</h2>
              <p className="muted" style={{ marginTop: 4 }}>
                Bairro: <strong>{createdOrder.neighborhood_snapshot}</strong> • Total:{' '}
                <strong>{formatBRL(createdOrder.total)}</strong> • Previsão:{' '}
                <strong>~{createdOrder.estimatedMinutes || 40} min</strong>
              </p>
            </div>
            <button className="btn btn-secondary" onClick={() => setCreatedOrder(null)}>
              Fechar aviso
            </button>
          </div>
        </div>
      )}

      <div className="store-layout">
        {/* Catálogo do Cardápio */}
        <div>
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

          {loading ? (
            <div className="card">Carregando cardápio...</div>
          ) : filteredMenu.length === 0 ? (
            <div className="card">Nenhum item encontrado com esse filtro.</div>
          ) : (
            <div className="menu-grid">
              {filteredMenu.map((item) => {
                const inCart = cart.find((c) => c.id === item.id);
                return (
                  <article
                    key={item.id}
                    className={`product-card ${!item.available ? 'unavailable' : ''}`}
                  >
                    <div>
                      <div className="flex-between" style={{ marginBottom: 8 }}>
                        <span className="badge badge-neutral">{item.category}</span>
                        {item.featured && item.available && (
                          <span className="badge badge-amber">Destaque</span>
                        )}
                        {!item.available && <span className="badge badge-red">Indisponível</span>}
                      </div>
                      <h3>{item.name}</h3>
                      <p className="muted" style={{ marginTop: 6 }}>
                        {item.description || 'Preparado artesanalmente com ingredientes selecionados.'}
                      </p>
                    </div>

                    <div className="flex-between">
                      <span className="product-price">{formatBRL(item.sale_price)}</span>
                      <button
                        className="btn btn-primary btn-sm"
                        disabled={!item.available}
                        onClick={() => addToCart(item)}
                      >
                        {inCart ? `+ Adicionar (${inCart.quantity})` : '+ Carrinho'}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>

        {/* Carrinho e Checkout */}
        {mobileCartOpen && (
          <div
            className="mobile-cart-backdrop"
            onClick={() => setMobileCartOpen(false)}
          />
        )}
        <aside className={`card cart-panel ${mobileCartOpen ? 'mobile-open' : ''}`}>
          <div className="flex-between" style={{ marginBottom: 12 }}>
            <h2>Seu Carrinho</h2>
            <div className="flex-gap">
              {cart.length > 0 && (
                <button className="btn btn-secondary btn-sm" onClick={() => setCart([])}>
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
            <p className="muted">Seu carrinho está vazio. Adicione produtos do cardápio ao lado.</p>
          ) : (
            <div>
              {cart.map((item) => (
                <div key={item.id} className="cart-item">
                  <div style={{ flex: 1 }}>
                    <div style={{ fontWeight: 600 }}>{item.name}</div>
                    <div className="muted">
                      {formatBRL(item.sale_price)} × {item.quantity} ={' '}
                      <strong>{formatBRL(Number(item.sale_price) * item.quantity)}</strong>
                    </div>
                  </div>
                  <div className="qty-control">
                    <button type="button" onClick={() => updateQty(item.id, -1)}>
                      −
                    </button>
                    <span>{item.quantity}</span>
                    <button type="button" onClick={() => updateQty(item.id, 1)}>
                      +
                    </button>
                  </div>
                </div>
              ))}

              {/* Área de atendimento por bairro */}
              <div className="field" style={{ marginTop: 14 }}>
                <label>Bairro para Entrega (Área de Atendimento)</label>
                <select
                  className="input"
                  value={selectedAreaId}
                  onChange={(e) => setSelectedAreaId(e.target.value)}
                >
                  <option value="">Selecione o bairro...</option>
                  {areas.map((area) => (
                    <option key={area.id} value={area.id}>
                      {area.neighborhood} — Frete {formatBRL(area.delivery_fee)} ({area.estimated_minutes} min)
                    </option>
                  ))}
                </select>
                {selectedArea?.free_shipping_min_order && (
                  <span className="muted">
                    Frete grátis em {selectedArea.neighborhood} para pedidos a partir de{' '}
                    <strong>{formatBRL(selectedArea.free_shipping_min_order)}</strong>.
                  </span>
                )}
              </div>

              {/* Cupom de desconto */}
              <form onSubmit={handleApplyCoupon} style={{ marginTop: 14 }}>
                <div className="field">
                  <label>Cupom de Desconto</label>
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
                    {appliedCouponCode && (
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        onClick={() => {
                          setAppliedCouponCode('');
                          setCouponInput('');
                        }}
                      >
                        Remover
                      </button>
                    )}
                  </div>
                </div>
              </form>

              {/* Resumo de valores */}
              <div className="summary-rows">
                <div className="summary-row">
                  <span>Subtotal dos produtos</span>
                  <span>{formatBRL(displaySubtotal)}</span>
                </div>
                <div className="summary-row">
                  <span>
                    Frete {selectedArea ? `(${selectedArea.neighborhood})` : ''}
                  </span>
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
                  <span>Total do Pedido</span>
                  <span>{quoting ? '...' : formatBRL(displayTotal)}</span>
                </div>
              </div>

              {/* Dados do cliente e endereço */}
              <form onSubmit={handleSubmitOrder} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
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
                <div className="form-grid">
                  <div className="field">
                    <label>Complemento</label>
                    <input
                      className="input"
                      value={addressComplement}
                      onChange={(e) => setAddressComplement(e.target.value)}
                      placeholder="Apto 42"
                    />
                  </div>
                  <div className="field">
                    <label>Pagamento</label>
                    <select
                      className="input"
                      value={paymentMethod}
                      onChange={(e) => setPaymentMethod(e.target.value)}
                    >
                      <option value="PIX">PIX</option>
                      <option value="CARTAO_ENTREGA">Cartão na Entrega</option>
                      <option value="DINHEIRO">Dinheiro</option>
                    </select>
                  </div>
                </div>
                <div className="field">
                  <label>Observações</label>
                  <input
                    className="input"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Ex: sem embalagem de presente, troco para 100"
                  />
                </div>

                <button
                  type="submit"
                  className="btn btn-primary"
                  style={{ marginTop: 6, padding: '12px 16px', fontSize: '1rem' }}
                  disabled={submitting || !selectedAreaId}
                >
                  {submitting ? 'Enviando pedido...' : `Finalizar Pedido • ${formatBRL(displayTotal)}`}
                </button>
              </form>
            </div>
          )}
        </aside>
      </div>

      {/* Barra fixa do carrinho para dispositivos móveis */}
      {cartCount > 0 && !mobileCartOpen && (
        <div className="mobile-cart-bar">
          <div>
            <div style={{ fontWeight: 700, fontSize: '0.92rem' }}>
              {cartCount} {cartCount === 1 ? 'item' : 'itens'} no carrinho
            </div>
            <div style={{ fontSize: '0.82rem', opacity: 0.9 }}>
              Total estimado: {formatBRL(displayTotal)}
            </div>
          </div>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setMobileCartOpen(true)}
          >
            Ver Carrinho
          </button>
        </div>
      )}
    </div>
  );
}
