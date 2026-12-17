import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  SearchIcon,
  TicketIcon,
  TrashIcon,
} from '../components/Icons.jsx';
import { PixPaymentCard } from '../components/PixPaymentCard.jsx';
import { Button, EmptyState, ErrorState, LoadingState } from '../components/ui';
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

function generateClientIdempotencyKey() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `docie-${crypto.randomUUID()}`;
  }
  return `docie-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function buildCartItemKey(menuItemId, optionIds = [], itemNotes = '') {
  const sorted = [...optionIds].map(Number).filter((n) => n > 0).sort((a, b) => a - b);
  return `${menuItemId}::${sorted.join(',')}::${String(itemNotes || '').trim()}`;
}

export function StorefrontPage({
  cart,
  setCart,
  search,
  setSearch,
  mobileCartOpen,
  setMobileCartOpen,
  onOrderCreated,
  onOpenTrack,
  showToast,
  storeProfile = DEFAULT_STORE_PROFILE,
}) {
  const typeMeta = STORE_TYPE_META[storeProfile?.store_type] || STORE_TYPE_META.CONFEITARIA;
  const [menuItems, setMenuItems] = useState([]);
  const [areas, setAreas] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [category, setCategory] = useState('Todos');
  const [selectedProduct, setSelectedProduct] = useState(null);
  const [modalQty, setModalQty] = useState(1);
  const [modalOptionIds, setModalOptionIds] = useState([]);
  const [modalItemNotes, setModalItemNotes] = useState('');
  const [modalOptionError, setModalOptionError] = useState('');

  const [fulfillmentType, setFulfillmentType] = useState('DELIVERY');
  const [selectedAreaId, setSelectedAreaId] = useState('');
  const [couponInput, setCouponInput] = useState('');
  const [appliedCouponCode, setAppliedCouponCode] = useState('');
  const [quote, setQuote] = useState(null);
  const [quoting, setQuoting] = useState(false);

  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const [addressZip, setAddressZip] = useState('');
  const [lookingUpCep, setLookingUpCep] = useState(false);
  const [cepHint, setCepHint] = useState(null);
  const lastCepQueriedRef = useRef('');
  const cepReqSeqRef = useRef(0);
  const [addressStreet, setAddressStreet] = useState('');
  const [addressNumber, setAddressNumber] = useState('');
  const [addressComplement, setAddressComplement] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('PIX');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [createdOrder, setCreatedOrder] = useState(null);
  const [pixCheckoutModalOrder, setPixCheckoutModalOrder] = useState(null);
  const [paymentConfig, setPaymentConfig] = useState(null);
  const [creatingCheckoutSession, setCreatingCheckoutSession] = useState(false);
  const idempotencyDraftRef = useRef({ signature: '', key: generateClientIdempotencyKey() });
  const checkoutSessionKeyRef = useRef({ orderCode: '', key: '' });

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

  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadInitial = useCallback(async () => {
    try {
      setLoading(true);
      setLoadError('');
      const [menuRes, areasRes, payCfgRes] = await Promise.all([
        api.getPublicMenu(),
        api.getPublicServiceAreas(),
        api.getPublicPaymentConfig().catch(() => ({ paymentConfig: null })),
      ]);
      if (!mountedRef.current) return;
      setMenuItems(menuRes.items || []);
      setPaymentConfig(payCfgRes?.paymentConfig || null);
      const areaList = areasRes.areas || [];
      setAreas(areaList);
      if (areaList.length > 0) {
        setSelectedAreaId((prev) => prev || String(areaList[0].id));
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setLoadError(err.message || 'Não foi possível carregar o cardápio.');
      showToast(err.message, 'error');
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    loadInitial();
  }, [loadInitial]);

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
    return cart.reduce(
      (sum, item) => sum + Number(item.unit_price_with_options ?? item.sale_price) * item.quantity,
      0
    );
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
          items: cart.map((c) => ({
            menuItemId: c.id,
            quantity: c.quantity,
            selectedOptionIds: Array.isArray(c.selectedOptionIds) ? c.selectedOptionIds : [],
            notes: c.itemNotes || undefined,
          })),
          fulfillmentType,
          serviceAreaId:
            fulfillmentType === 'DELIVERY' && selectedAreaId ? Number(selectedAreaId) : null,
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
  }, [cart, fulfillmentType, selectedAreaId, appliedCouponCode, showToast]);

  function addToCart(product, qty = 1, optionsConfig = null) {
    if (!product.available) return;
    if (!optionsConfig && Array.isArray(product.optionGroups) && product.optionGroups.length > 0) {
      openProductModal(product);
      return;
    }

    const selectedOptions = optionsConfig?.selectedOptions || [];
    const selectedOptionIds = selectedOptions.map((opt) => opt.id);
    const optionsDelta = selectedOptions.reduce((sum, opt) => sum + Number(opt.price_delta || 0), 0);
    const cleanItemNotes = String(optionsConfig?.itemNotes || '').trim();
    const cartKey = buildCartItemKey(product.id, selectedOptionIds, cleanItemNotes);
    const unitPriceWithOptions = Number(product.sale_price) + optionsDelta;

    setCreatedOrder(null);
    setCart((prev) => {
      const existing = prev.find((i) => (i.cartKey || String(i.id)) === cartKey);
      if (existing) {
        return prev.map((i) =>
          (i.cartKey || String(i.id)) === cartKey
            ? { ...i, quantity: Math.min(100, i.quantity + qty) }
            : i
        );
      }
      return [
        ...prev,
        {
          ...product,
          cartKey,
          selectedOptionIds,
          selectedOptions,
          itemNotes: cleanItemNotes,
          unit_price_with_options: unitPriceWithOptions,
          quantity: Math.min(100, qty),
        },
      ];
    });
    showToast(`${qty}× ${product.name} adicionado à sacola.`, 'success');
  }

  function openProductModal(product) {
    if (!product.available) return;
    setSelectedProduct(product);
    setModalQty(1);
    setModalOptionIds([]);
    setModalItemNotes('');
    setModalOptionError('');
  }

  function toggleModalOption(group, optId) {
    setModalOptionError('');
    const groupOptionIds = new Set((group.items || []).map((o) => o.id));
    setModalOptionIds((prev) => {
      const isSelected = prev.includes(optId);
      if (Number(group.max_select || 1) === 1) {
        const others = prev.filter((id) => !groupOptionIds.has(id));
        if (isSelected && !group.required && Number(group.min_select || 0) === 0) {
          return others;
        }
        return [...others, optId];
      }
      if (isSelected) {
        return prev.filter((id) => id !== optId);
      }
      const currentInGroup = prev.filter((id) => groupOptionIds.has(id)).length;
      if (currentInGroup >= Number(group.max_select || 1)) {
        setModalOptionError(
          `Grupo "${group.name}" permite no máximo ${group.max_select} seleção(ões).`
        );
        return prev;
      }
      return [...prev, optId];
    });
  }

  function handleConfirmModalAdd() {
    if (!selectedProduct) return;
    const groups = Array.isArray(selectedProduct.optionGroups)
      ? selectedProduct.optionGroups
      : [];
    const selectedOptions = [];

    for (const group of groups) {
      const groupItems = group.items || [];
      const chosenInGroup = groupItems.filter((opt) => modalOptionIds.includes(opt.id));
      const effectiveMin = group.required
        ? Math.max(1, Number(group.min_select || 0))
        : Number(group.min_select || 0);
      const maxSelect = Math.max(1, Number(group.max_select || 1));

      if (chosenInGroup.length < effectiveMin) {
        setModalOptionError(
          `Selecione pelo menos ${effectiveMin} opção(ões) em "${group.name}".`
        );
        return;
      }
      if (chosenInGroup.length > maxSelect) {
        setModalOptionError(
          `Selecione no máximo ${maxSelect} opção(ões) em "${group.name}".`
        );
        return;
      }
      for (const opt of chosenInGroup) {
        selectedOptions.push({
          id: opt.id,
          groupName: group.name,
          name: opt.name,
          price_delta: Number(opt.price_delta || 0),
        });
      }
    }

    addToCart(selectedProduct, modalQty, {
      selectedOptions,
      itemNotes: modalItemNotes,
    });
    setSelectedProduct(null);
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

  function updateQty(cartKey, delta) {
    setCart((prev) =>
      prev
        .map((i) =>
          (i.cartKey || String(i.id)) === cartKey
            ? { ...i, quantity: Math.min(100, i.quantity + delta) }
            : i
        )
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
    if (submitting) return;
    if (cart.length === 0) {
      showToast('Sua sacola está vazia.', 'error');
      return;
    }
    if (fulfillmentType === 'DELIVERY' && !selectedAreaId) {
      showToast('Selecione o bairro de entrega.', 'error');
      return;
    }

    const orderPayload = {
      customerName,
      customerPhone,
      customerEmail: customerEmail.trim() || undefined,
      fulfillmentType,
      serviceAreaId: fulfillmentType === 'DELIVERY' ? Number(selectedAreaId) : null,
      addressZip: fulfillmentType === 'DELIVERY' && addressZip.trim() ? addressZip.trim() : undefined,
      addressStreet: fulfillmentType === 'DELIVERY' ? addressStreet : undefined,
      addressNumber: fulfillmentType === 'DELIVERY' ? addressNumber : undefined,
      addressComplement: fulfillmentType === 'DELIVERY' ? addressComplement : undefined,
      paymentMethod,
      notes,
      couponCode: appliedCouponCode || undefined,
      items: cart.map((c) => ({
        menuItemId: c.id,
        quantity: c.quantity,
        selectedOptionIds: Array.isArray(c.selectedOptionIds) ? c.selectedOptionIds : [],
        notes: c.itemNotes || undefined,
      })),
    };

    const draftSignature = JSON.stringify(orderPayload);
    if (idempotencyDraftRef.current.signature !== draftSignature) {
      idempotencyDraftRef.current = {
        signature: draftSignature,
        key: generateClientIdempotencyKey(),
      };
    }

    try {
      setSubmitting(true);
      const { order } = await api.createOrder(orderPayload, {
        idempotencyKey: idempotencyDraftRef.current.key,
      });
      idempotencyDraftRef.current = { signature: '', key: generateClientIdempotencyKey() };
      checkoutSessionKeyRef.current = {
        orderCode: order.order_code,
        key: generateClientIdempotencyKey(),
      };
      setCreatedOrder(order);
      if (order.pix) {
        setPixCheckoutModalOrder(order);
      }
      setCart([]);
      setAppliedCouponCode('');
      setCouponInput('');
      setCustomerEmail('');
      setAddressZip('');
      setCepHint(null);
      lastCepQueriedRef.current = '';
      setNotes('');
      setMobileCartOpen(false);
      showToast(`Pedido ${order.order_code} recebido! Aguardando confirmação da loja.`, 'success');
      if (onOrderCreated) onOrderCreated(order.order_code);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setSubmitting(false);
    }
  }

  function formatZipInput(raw) {
    const digits = String(raw || '').replace(/\D/g, '').slice(0, 8);
    if (digits.length > 5) {
      return `${digits.slice(0, 5)}-${digits.slice(5)}`;
    }
    return digits;
  }

  async function handleLookupCep(rawValue, { force = false } = {}) {
    const digits = String(rawValue || addressZip || '').replace(/\D/g, '').slice(0, 8);
    if (digits.length !== 8) {
      if (force) {
        setCepHint({
          tone: 'error',
          text: 'Informe os 8 dígitos do CEP ou preencha o endereço manualmente.',
        });
      }
      return;
    }
    if (!force && lastCepQueriedRef.current === digits) {
      return;
    }
    lastCepQueriedRef.current = digits;
    const reqSeq = ++cepReqSeqRef.current;

    try {
      setLookingUpCep(true);
      setCepHint(null);
      const res = await api.lookupCep(digits);
      if (!mountedRef.current || cepReqSeqRef.current !== reqSeq) return;
      if (res.unavailable || !res.found) {
        if (res.unavailable) {
          lastCepQueriedRef.current = '';
        }
        setCepHint({
          tone: 'info',
          text:
            res.message ||
            'CEP não encontrado automaticamente. Você pode preencher o endereço manualmente.',
        });
        return;
      }

      if (res.street) {
        setAddressStreet(res.street);
      }
      if (res.complement) {
        setAddressComplement((prev) => prev || res.complement);
      }
      if (res.matchedServiceAreaId) {
        setSelectedAreaId(String(res.matchedServiceAreaId));
        setCepHint({
          tone: 'success',
          text: `${res.neighborhood || 'Bairro'} identificado (${res.city}/${res.state}) — bairro atendido selecionado automaticamente.`,
        });
      } else {
        setCepHint({
          tone: 'info',
          text: res.outsideServiceArea
            ? `${res.neighborhood || 'Endereço'} (${res.city}/${res.state}) não correspondeu automaticamente a um bairro cadastrado; confirme o bairro de entrega acima.`
            : `Endereço localizado (${res.city}/${res.state}).`,
        });
      }
    } catch (err) {
      if (!mountedRef.current || cepReqSeqRef.current !== reqSeq) return;
      lastCepQueriedRef.current = '';
      setCepHint({
        tone: 'info',
        text: err.message || 'Não foi possível consultar o CEP. Preencha manualmente.',
      });
    } finally {
      if (mountedRef.current && cepReqSeqRef.current === reqSeq) {
        setLookingUpCep(false);
      }
    }
  }

  const cartCount = cart.reduce((sum, item) => sum + item.quantity, 0);
  const selectedArea =
    fulfillmentType === 'DELIVERY'
      ? areas.find((a) => String(a.id) === String(selectedAreaId))
      : null;
  const displaySubtotal = quote ? quote.subtotal : cartSubtotal;
  const displayFee =
    fulfillmentType === 'PICKUP'
      ? 0
      : quote
      ? quote.deliveryFee
      : Number(selectedArea?.delivery_fee || 0);
  const displayDiscount = quote ? quote.discountAmount : 0;
  const displayTotal = quote
    ? quote.total
    : Math.max(0, cartSubtotal + displayFee - displayDiscount);

  const freeMin =
    fulfillmentType === 'DELIVERY' && selectedArea?.free_shipping_min_order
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
          <div className="flex-between" style={{ gap: 12, flexWrap: 'wrap' }}>
            <div>
              <span className="badge badge-amber">
                <CheckIcon size={13} />
                Pedido recebido — aguardando confirmação
              </span>
              <h2 style={{ marginTop: 10, fontSize: '1.65rem' }}>
                Código {createdOrder.order_code}
              </h2>
              <div className="order-confirmed-meta tabular">
                <span>
                  {createdOrder.fulfillment_type === 'PICKUP' ? (
                    <strong>Retirada no balcão</strong>
                  ) : (
                    <>
                      Entrega em <strong>{createdOrder.neighborhood_snapshot}</strong>
                    </>
                  )}
                </span>
                <span>
                  Total <strong>{formatBRL(createdOrder.total)}</strong>
                </span>
                {createdOrder.fulfillment_type !== 'PICKUP' && (
                  <span>
                    Previsão aproximada <strong>{createdOrder.estimatedMinutes || 40} min</strong>
                  </span>
                )}
                <span>
                  {createdOrder.payment_method === 'PIX'
                    ? 'Pagamento PIX pendente'
                    : 'Pagamento na entrega ou retirada'}
                </span>
              </div>
            </div>
            <div className="flex-gap" style={{ flexWrap: 'wrap' }}>
              {paymentConfig?.enabled &&
                (createdOrder.payment_method === 'PIX' || createdOrder.payment_method === 'CARTAO') && (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={creatingCheckoutSession}
                    onClick={async () => {
                      try {
                        setCreatingCheckoutSession(true);
                        if (
                          checkoutSessionKeyRef.current.orderCode !== createdOrder.order_code ||
                          !checkoutSessionKeyRef.current.key
                        ) {
                          checkoutSessionKeyRef.current = {
                            orderCode: createdOrder.order_code,
                            key: generateClientIdempotencyKey(),
                          };
                        }
                        const res = await api.createPublicPaymentSession(
                          createdOrder.order_code,
                          {},
                          { idempotencyKey: checkoutSessionKeyRef.current.key }
                        );
                        if (res?.payment?.checkoutUrl) {
                          window.location.assign(res.payment.checkoutUrl);
                        } else {
                          showToast('Sessão iniciada sem URL de retorno.', 'warning');
                        }
                      } catch (err) {
                        checkoutSessionKeyRef.current = {
                          orderCode: createdOrder.order_code,
                          key: generateClientIdempotencyKey(),
                        };
                        showToast(err.message, 'error');
                      } finally {
                        setCreatingCheckoutSession(false);
                      }
                    }}
                  >
                    {creatingCheckoutSession
                      ? 'Redirecionando...'
                      : 'Pagar online via Mercado Pago'}
                  </button>
                )}
              {onOpenTrack && (
                <button
                  type="button"
                  className={paymentConfig?.enabled ? 'btn btn-secondary btn-sm' : 'btn btn-primary btn-sm'}
                  onClick={() => onOpenTrack(createdOrder.order_code)}
                >
                  Acompanhar pedido
                </button>
              )}
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setCreatedOrder(null)}
              >
                Fechar
              </button>
            </div>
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
                  const totalInCart = cart
                    .filter((c) => c.id === item.id)
                    .reduce((sum, c) => sum + c.quantity, 0);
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
                        {totalInCart > 0 ? (
                          <button
                            type="button"
                            className="quick-qty-badge"
                            aria-label={`Adicionar mais ${item.name}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              addToCart(item, 1);
                            }}
                          >
                            {totalInCart}×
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
            <LoadingState
              title="Carregando cardápio..."
              description="Buscando opções disponíveis e bairros atendidos."
              rows={4}
            />
          ) : loadError ? (
            <ErrorState
              title="Não foi possível carregar o cardápio"
              message={loadError}
              onRetry={loadInitial}
            />
          ) : groupedByCategory.length === 0 ? (
            <EmptyState
              icon={<SearchIcon size={22} />}
              title="Nenhum item encontrado"
              description="Não encontramos produtos para este filtro. Tente outro termo ou limpe a busca."
              action={
                (category !== 'Todos' || search.trim()) && (
                  <Button
                    variant="secondary"
                    onClick={() => {
                      setCategory('Todos');
                      setSearch('');
                    }}
                  >
                    Limpar filtros
                  </Button>
                )
              }
            />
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
                    const totalInCart = cart
                      .filter((c) => c.id === item.id)
                      .reduce((sum, c) => sum + c.quantity, 0);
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
                            (totalInCart > 0 ? (
                              <button
                                type="button"
                                className="quick-qty-badge"
                                aria-label={`Adicionar mais ${item.name}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  addToCart(item, 1);
                                }}
                              >
                                {totalInCart} +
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
                {fulfillmentType === 'PICKUP' ? (
                  <div className="muted">Retirada no balcão</div>
                ) : selectedArea ? (
                  <div className="muted">Entrega em {selectedArea.neighborhood}</div>
                ) : null}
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

              {cart.map((item) => {
                const itemKey = item.cartKey || String(item.id);
                const unitPrice = Number(item.unit_price_with_options ?? item.sale_price);
                return (
                  <div key={itemKey} className="cart-item">
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 600, fontSize: '0.9rem' }}>{item.name}</div>
                      {Array.isArray(item.selectedOptions) && item.selectedOptions.length > 0 && (
                        <div className="muted" style={{ fontSize: '0.78rem', marginTop: 2 }}>
                          {item.selectedOptions.map((opt) => opt.name).join(', ')}
                        </div>
                      )}
                      {item.itemNotes && (
                        <div className="muted" style={{ fontSize: '0.76rem', marginTop: 2 }}>
                          Obs.: {item.itemNotes}
                        </div>
                      )}
                      <div className="muted tabular">
                        {formatBRL(unitPrice * item.quantity)}
                      </div>
                    </div>
                    <div className="qty-control">
                      <button
                        type="button"
                        aria-label={`Diminuir quantidade de ${item.name}`}
                        onClick={() => updateQty(itemKey, -1)}
                      >
                        {item.quantity === 1 ? <TrashIcon size={14} /> : <MinusIcon size={14} />}
                      </button>
                      <span className="qty-value">{item.quantity}</span>
                      <button
                        type="button"
                        aria-label={`Aumentar quantidade de ${item.name}`}
                        onClick={() => updateQty(itemKey, 1)}
                      >
                        <PlusIcon size={14} />
                      </button>
                    </div>
                  </div>
                );
              })}

              <div className="field" style={{ marginTop: 14 }}>
                <label>Recebimento</label>
                <div className="payment-chips">
                  {[
                    { id: 'DELIVERY', label: 'Entrega' },
                    { id: 'PICKUP', label: 'Retirada no balcão' },
                  ].map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className={`payment-chip ${fulfillmentType === opt.id ? 'active' : ''}`}
                      onClick={() => setFulfillmentType(opt.id)}
                    >
                      <span>{opt.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              {fulfillmentType === 'DELIVERY' && (
                <div className="field" style={{ marginTop: 10 }}>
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
              )}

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
                  <span>{fulfillmentType === 'PICKUP' ? 'Retirada no balcão' : 'Taxa de entrega'}</span>
                  <span>
                    {fulfillmentType === 'PICKUP' || quote?.freeShippingApplied ? (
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
                <div className="field">
                  <label>E-mail (opcional — atualizações do pedido)</label>
                  <input
                    type="email"
                    className="input"
                    maxLength={160}
                    value={customerEmail}
                    onChange={(e) => setCustomerEmail(e.target.value)}
                    placeholder="voce@exemplo.com.br"
                  />
                </div>
                {fulfillmentType === 'DELIVERY' && (
                  <>
                    <div className="field">
                      <label>CEP (opcional — autopreenchimento)</label>
                      <div className="flex-gap">
                        <input
                          className="input"
                          inputMode="numeric"
                          maxLength={9}
                          value={addressZip}
                          onChange={(e) => {
                            const formatted = formatZipInput(e.target.value);
                            setAddressZip(formatted);
                            if (formatted.replace(/\D/g, '').length === 8) {
                              handleLookupCep(formatted);
                            }
                          }}
                          placeholder="00000-000"
                        />
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={lookingUpCep || addressZip.replace(/\D/g, '').length !== 8}
                          onClick={() => handleLookupCep(addressZip, { force: true })}
                        >
                          {lookingUpCep ? 'Buscando...' : 'Buscar CEP'}
                        </button>
                      </div>
                      {cepHint && (
                        <small
                          style={{
                            color:
                              cepHint.tone === 'success'
                                ? 'var(--green)'
                                : cepHint.tone === 'error'
                                ? 'var(--red, #b91c1c)'
                                : 'var(--ink-muted)',
                            fontSize: '0.78rem',
                          }}
                        >
                          {cepHint.text}
                        </small>
                      )}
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
                  </>
                )}

                <div className="field">
                  <label>Forma de pagamento</label>
                  <div className="payment-chips">
                    {[
                      { id: 'PIX', label: 'PIX', Icon: QrCodeIcon },
                      { id: 'CARTAO', label: 'Cartão', Icon: CreditCardIcon },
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
                      ? 'O QR Code e a Chave PIX serão gerados na etapa seguinte (pagamento aguardando confirmação).'
                      : 'Pagamento realizado na entrega ou retirada.'}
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
                  className="btn btn-primary tabular"
                  style={{ marginTop: 6, padding: '13px 16px', fontSize: '0.94rem' }}
                  disabled={submitting || (fulfillmentType === 'DELIVERY' && !selectedAreaId)}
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

            {Array.isArray(selectedProduct.optionGroups) && selectedProduct.optionGroups.length > 0 && (
              <div style={{ marginTop: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
                {selectedProduct.optionGroups.map((group) => {
                  const effectiveMin = group.required
                    ? Math.max(1, Number(group.min_select || 0))
                    : Number(group.min_select || 0);
                  const maxSelect = Math.max(1, Number(group.max_select || 1));
                  const isSingle = maxSelect === 1;
                  return (
                    <div
                      key={group.id}
                      style={{
                        border: '1px solid var(--border)',
                        borderRadius: 10,
                        padding: 12,
                      }}
                    >
                      <div className="flex-between" style={{ marginBottom: 8 }}>
                        <div>
                          <strong style={{ fontSize: '0.94rem' }}>{group.name}</strong>
                          <div className="muted" style={{ fontSize: '0.78rem' }}>
                            {isSingle ? 'Escolha 1 opção' : `Escolha de ${effectiveMin} até ${maxSelect}`}
                          </div>
                        </div>
                        <span className={`badge ${effectiveMin > 0 ? 'badge-amber' : 'badge-neutral'}`}>
                          {effectiveMin > 0 ? 'Obrigatório' : 'Opcional'}
                        </span>
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        {(group.items || []).map((opt) => {
                          const checked = modalOptionIds.includes(opt.id);
                          return (
                            <label
                              key={opt.id}
                              className="flex-between"
                              style={{
                                padding: '6px 8px',
                                borderRadius: 8,
                                cursor: 'pointer',
                                background: checked ? 'rgba(0,0,0,0.04)' : 'transparent',
                                fontSize: '0.88rem',
                              }}
                            >
                              <span className="flex-gap">
                                <input
                                  type={isSingle ? 'radio' : 'checkbox'}
                                  name={`option-group-${group.id}`}
                                  checked={checked}
                                  onChange={() => toggleModalOption(group, opt.id)}
                                />
                                <span>{opt.name}</span>
                              </span>
                              <span className="muted tabular">
                                {Number(opt.price_delta) > 0
                                  ? `+ ${formatBRL(opt.price_delta)}`
                                  : 'Incluso'}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="field" style={{ marginTop: 14 }}>
              <label htmlFor="modal-item-notes">Observação do item (opcional)</label>
              <input
                id="modal-item-notes"
                className="input"
                maxLength={250}
                value={modalItemNotes}
                onChange={(e) => setModalItemNotes(e.target.value)}
                placeholder="Ex: sem granulado, embalagem separada"
              />
            </div>

            {modalOptionError && (
              <div style={{ marginTop: 10, color: 'var(--red)', fontSize: '0.84rem', fontWeight: 600 }}>
                {modalOptionError}
              </div>
            )}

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
                  onClick={() => setModalQty((q) => Math.min(100, q + 1))}
                >
                  <PlusIcon size={15} />
                </button>
              </div>

              <button
                type="button"
                className="btn btn-primary tabular modal-add-btn"
                onClick={handleConfirmModalAdd}
              >
                Adicionar à sacola (
                {formatBRL(
                  (Number(selectedProduct.sale_price) +
                    (selectedProduct.optionGroups || [])
                      .flatMap((g) => g.items || [])
                      .filter((o) => modalOptionIds.includes(o.id))
                      .reduce((sum, o) => sum + Number(o.price_delta || 0), 0)) *
                    modalQty
                )}
                )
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
                <span className="badge badge-amber">Etapa 2 de 2 — Pagamento PIX pendente</span>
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
              Realize o pagamento usando o QR Code, a Chave PIX ou o PIX Copia e Cola abaixo{' '}
              {pixCheckoutModalOrder.fulfillment_type === 'PICKUP' ? (
                <>
                  para confirmar sua <strong>retirada no balcão</strong>.
                </>
              ) : (
                <>
                  para confirmar sua entrega em{' '}
                  <strong>{pixCheckoutModalOrder.neighborhood_snapshot}</strong>.
                </>
              )}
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
                onClick={() => {
                  const code = pixCheckoutModalOrder.order_code;
                  setPixCheckoutModalOrder(null);
                  if (onOpenTrack) onOpenTrack(code);
                }}
              >
                Fechar e acompanhar pedido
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
