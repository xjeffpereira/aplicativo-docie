import React, { useEffect, useState } from 'react';
import { api } from '../../api/client.js';
import { formatBRL, formatDateTime } from '../../utils/format.js';
import { ExternalLinkIcon, PlusIcon, SearchIcon } from '../Icons.jsx';
import { Button, ConfirmDialog, FormField, ResponsiveDataView, StatusBanner } from '../ui';

const STOCK_UNITS = ['un', 'kg', 'g', 'L', 'ml', 'cx', 'pct', 'dz'];
const WEIGHT_UNITS = ['g', 'kg', 'ml', 'L', 'un'];

const MOVEMENT_TYPE_META = {
  IN: { label: 'Entrada', badgeClass: 'badge-green' },
  OUT: { label: 'Saída', badgeClass: 'badge-amber' },
  LOSS: { label: 'Perda / Quebra', badgeClass: 'badge-red' },
  ADJUSTMENT: { label: 'Ajuste inventário', badgeClass: 'badge-blue' },
  ORDER_DEDUCTION: { label: 'Baixa pedido', badgeClass: 'badge-purple' },
  ORDER_RETURN: { label: 'Estorno pedido', badgeClass: 'badge-teal' },
};

const MARKETPLACES = [
  { id: 'mercadolivre', label: 'Mercado Livre', badge: 'ML' },
  { id: 'shopee', label: 'Shopee', badge: 'Shopee' },
  { id: 'amazon', label: 'Amazon', badge: 'Amazon' },
];

const ALL_MARKETPLACE_IDS = MARKETPLACES.map((m) => m.id);

const EMPTY_FORM = {
  name: '',
  sku: '',
  category: 'Ingredientes',
  unit: 'kg',
  packageWeight: '',
  packageWeightUnit: 'kg',
  quantity: 0,
  minQuantity: 1,
  unitCost: 0,
  referenceCost: '',
  networkSearchQuery: '',
  networkSourceUrl: '',
  networkMarketplaces: [...ALL_MARKETPLACE_IDS],
  autoSearchEnabled: true,
  allowNegativeStock: false,
};

function formatMeasureSummary({ unit, quantity, unitCost, packageWeight, packageWeightUnit }) {
  const weightNum = Number(String(packageWeight ?? '').replace(',', '.'));
  if (!Number.isFinite(weightNum) || weightNum <= 0) return null;
  const wUnit = packageWeightUnit || (WEIGHT_UNITS.includes(unit) ? unit : 'g');
  const qtyNum = Number(String(quantity ?? 0).replace(',', '.'));
  const costNum = Number(String(unitCost ?? 0).replace(',', '.'));

  const perItemText = `${weightNum} ${wUnit}`;
  let totalText = null;
  let normalizedCostText = null;

  const isMass = wUnit === 'g' || wUnit === 'kg';
  const isVol = wUnit === 'ml' || wUnit === 'L';
  const baseQtyPerItem = wUnit === 'kg' || wUnit === 'L' ? weightNum * 1000 : weightNum;
  const controlLower = String(unit || '').trim().toLowerCase();
  const isContinuousControl = ['kg', 'g', 'l', 'ml'].includes(controlLower);

  if (isContinuousControl) {
    const controlIsMass = controlLower === 'kg' || controlLower === 'g';
    const controlIsVol = controlLower === 'l' || controlLower === 'ml';
    const sameCategory = (controlIsMass && isMass) || (controlIsVol && isVol);
    if (sameCategory && Number.isFinite(qtyNum) && qtyNum > 0 && baseQtyPerItem > 0) {
      const stockBase = controlLower === 'kg' || controlLower === 'l' ? qtyNum * 1000 : qtyNum;
      const packs = stockBase / baseQtyPerItem;
      totalText = `≈ ${packs.toFixed(1).replace(/\.0$/, '')} emb. de ${perItemText}`;
    }
    return { perItemText, totalText, normalizedCostText: null, isContinuousControl: true };
  }

  if (Number.isFinite(qtyNum) && qtyNum > 0) {
    if (isMass) {
      const totalG = qtyNum * baseQtyPerItem;
      totalText = totalG >= 1000 ? `${(totalG / 1000).toFixed(2).replace(/\.00$/, '')} kg` : `${totalG.toFixed(0)} g`;
    } else if (isVol) {
      const totalMl = qtyNum * baseQtyPerItem;
      totalText = totalMl >= 1000 ? `${(totalMl / 1000).toFixed(2).replace(/\.00$/, '')} L` : `${totalMl.toFixed(0)} ml`;
    } else {
      totalText = `${(qtyNum * weightNum).toFixed(2).replace(/\.00$/, '')} ${wUnit}`;
    }
  }

  if (Number.isFinite(costNum) && costNum > 0 && (isMass || isVol) && baseQtyPerItem > 0) {
    const costPer1000 = (costNum / baseQtyPerItem) * 1000;
    normalizedCostText = `${formatBRL(costPer1000)} / ${isMass ? 'kg' : 'L'}`;
  }

  return { perItemText, totalText, normalizedCostText, isContinuousControl: false };
}

function parseItemMarketplaces(raw) {
  if (Array.isArray(raw) && raw.length > 0) return raw;
  if (typeof raw === 'string' && raw.trim()) {
    return raw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  }
  return [...ALL_MARKETPLACE_IDS];
}

export function StockTab({ stockItems, onReload, showToast }) {
  const [form, setForm] = useState(EMPTY_FORM);
  const [editingId, setEditingId] = useState(null);
  const [formOpen, setFormOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [checkingId, setCheckingId] = useState(null);
  const [checkingAll, setCheckingAll] = useState(false);
  const [quotesModalItem, setQuotesModalItem] = useState(null);
  const [quotesList, setQuotesList] = useState([]);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [movementTarget, setMovementTarget] = useState(null);
  const [movementType, setMovementType] = useState('IN');
  const [movementQty, setMovementQty] = useState('1');
  const [movementReason, setMovementReason] = useState('');
  const [movementError, setMovementError] = useState('');
  const [savingMovement, setSavingMovement] = useState(false);
  const [movementsModalTitle, setMovementsModalTitle] = useState('');
  const [movementsList, setMovementsList] = useState([]);
  const [movementsOpen, setMovementsOpen] = useState(false);
  const [loadingMovements, setLoadingMovements] = useState(false);

  useEffect(() => {
    if (!quotesModalItem && !movementTarget && !movementsOpen) return undefined;
    function handleKeyDown(e) {
      if (e.key !== 'Escape') return;
      if (movementTarget && !savingMovement) {
        setMovementTarget(null);
      } else if (movementsOpen) {
        setMovementsOpen(false);
      } else if (quotesModalItem) {
        setQuotesModalItem(null);
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [quotesModalItem, movementTarget, savingMovement, movementsOpen]);

  const [radarPrompt, setRadarPrompt] = useState('');
  const [radarMarketplaces, setRadarMarketplaces] = useState([...ALL_MARKETPLACE_IDS]);
  const [radarStockId, setRadarStockId] = useState('');
  const [radarSearching, setRadarSearching] = useState(false);
  const [radarOutcome, setRadarOutcome] = useState(null);

  function toggleMarketplace(list, setList, id) {
    if (list.includes(id)) {
      if (list.length === 1) return;
      setList(list.filter((m) => m !== id));
    } else {
      setList([...list, id]);
    }
  }

  function startEdit(item) {
    setEditingId(item.id);
    setFormOpen(true);
    setForm({
      name: item.name,
      sku: item.sku || '',
      category: item.category,
      unit: item.unit,
      packageWeight:
        item.package_weight !== null && item.package_weight !== undefined
          ? String(item.package_weight)
          : '',
      packageWeightUnit:
        item.package_weight_unit ||
        (WEIGHT_UNITS.includes(item.unit) ? item.unit : 'g'),
      quantity: item.quantity,
      minQuantity: item.min_quantity,
      unitCost: item.unit_cost,
      referenceCost: item.reference_cost ?? '',
      networkSearchQuery: item.network_search_query || '',
      networkSourceUrl: item.network_source_url || '',
      networkMarketplaces: parseItemMarketplaces(item.network_marketplaces),
      autoSearchEnabled: item.auto_search_enabled,
      allowNegativeStock: Boolean(item.allow_negative_stock),
    });
  }

  function resetForm() {
    setEditingId(null);
    setFormOpen(false);
    setForm(EMPTY_FORM);
  }

  async function handleRadarSearch(e) {
    e.preventDefault();
    const cleanPrompt = radarPrompt.trim();
    if (!cleanPrompt) {
      showToast('Digite um termo de busca (ex: chocolate meio amargo 1kg).', 'error');
      return;
    }

    try {
      setRadarSearching(true);
      setRadarOutcome(null);

      if (radarStockId) {
        const res = await api.checkStockNetworkPrice(Number(radarStockId), {
          applyToCost: false,
          prompt: cleanPrompt,
          marketplaces: radarMarketplaces,
        });
        setRadarOutcome({
          prompt: cleanPrompt,
          stockItemId: Number(radarStockId),
          results: res.marketplaceResults || [],
          bestQuote: res.quote
            ? {
                provider: res.quote.provider,
                foundPrice: Number(res.quote.found_price),
                isPromotion: res.quote.is_promotion,
                discountPct: Number(res.quote.discount_pct || 0),
              }
            : null,
        });
        showToast(
          `Melhor cotação encontrada em ${res.quote?.provider}: ${formatBRL(res.quote?.found_price)}`,
          'success'
        );
        await onReload();
      } else {
        const res = await api.searchStockByPrompt({
          prompt: cleanPrompt,
          marketplaces: radarMarketplaces,
        });
        setRadarOutcome({
          prompt: res.prompt,
          stockItemId: null,
          results: res.results || [],
          bestQuote: res.bestQuote || null,
        });
        if (res.bestQuote) {
          showToast(
            `Melhor valor encontrado em ${res.bestQuote.provider}: ${formatBRL(res.bestQuote.foundPrice)}`,
            'success'
          );
        } else {
          showToast(
            'Nenhum marketplace retornou preço automaticamente. Use os links diretos abaixo.',
            'info'
          );
        }
      }
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setRadarSearching(false);
    }
  }

  function prefillNewStockFromQuote(quoteResult, promptText) {
    let detectedWeight = '';
    let detectedUnit = 'g';
    const labelMatch = /^(\d+(?:[.,]\d+)?)\s*(kg|g|ml|L|un)$/i.exec(
      String(quoteResult.detectedMeasureLabel || '').trim()
    );
    if (labelMatch) {
      detectedWeight = labelMatch[1].replace(',', '.');
      detectedUnit = labelMatch[2].toLowerCase() === 'l' ? 'L' : labelMatch[2];
    }
    setEditingId(null);
    setForm({
      ...EMPTY_FORM,
      name: quoteResult.foundTitle?.slice(0, 80) || promptText,
      unit: detectedWeight && WEIGHT_UNITS.includes(detectedUnit) ? detectedUnit : 'un',
      packageWeight: detectedWeight,
      packageWeightUnit: detectedUnit,
      unitCost: quoteResult.foundPrice,
      referenceCost: quoteResult.originalPrice || quoteResult.foundPrice,
      networkSearchQuery: promptText,
      networkMarketplaces: [...radarMarketplaces],
    });
    setFormOpen(true);
    showToast('Dados preenchidos no formulário de cadastro de estoque.', 'success');
  }

  async function handleSubmit(e) {
    e.preventDefault();
    try {
      setSaving(true);
      const payload = {
        ...form,
        packageWeight: form.packageWeight === '' ? null : form.packageWeight,
        packageWeightUnit: form.packageWeight === '' ? null : form.packageWeightUnit,
      };
      if (editingId) {
        const res = await api.updateStockItem(editingId, payload);
        const sugCount = res.suggestions?.length || 0;
        showToast(
          sugCount > 0
            ? `Insumo atualizado e ${sugCount} sugestão(ões) de preço gerada(s).`
            : 'Insumo atualizado.',
          'success'
        );
      } else {
        await api.createStockItem(payload);
        showToast('Produto cadastrado no estoque.', 'success');
      }
      resetForm();
      await onReload();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setSaving(false);
    }
  }

  function handleMovement(item, type = 'IN') {
    setMovementTarget(item);
    setMovementType(type);
    setMovementQty('1');
    setMovementReason('');
    setMovementError('');
  }

  async function submitMovement(e) {
    e.preventDefault();
    if (!movementTarget) return;
    const qty = Number(String(movementQty).replace(',', '.'));
    if (!Number.isFinite(qty) || qty === 0) {
      setMovementError('Informe uma quantidade válida diferente de zero.');
      return;
    }
    if ((movementType === 'LOSS' || movementType === 'ADJUSTMENT') && movementReason.trim().length < 3) {
      setMovementError('Informe o motivo (mínimo 3 caracteres) para perdas ou ajustes.');
      return;
    }
    try {
      setSavingMovement(true);
      setMovementError('');
      await api.addStockMovement(movementTarget.id, {
        movementType,
        quantity: qty,
        reason: movementReason.trim() || undefined,
      });
      showToast('Movimentação registrada no histórico.', 'success');
      setMovementTarget(null);
      await onReload();
    } catch (err) {
      setMovementError(err.message);
      showToast(err.message, 'error');
    } finally {
      setSavingMovement(false);
    }
  }

  async function openMovementsHistory(item = null) {
    try {
      setMovementsOpen(true);
      setLoadingMovements(true);
      setMovementsModalTitle(
        item ? `Movimentações: ${item.name}` : 'Histórico geral de movimentações'
      );
      const res = item
        ? await api.getStockItemMovements(item.id)
        : await api.getStockMovements();
      setMovementsList(res.movements || []);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setLoadingMovements(false);
    }
  }

  async function handleCheckNetwork(item) {
    try {
      setCheckingId(item.id);
      const marketplaces = parseItemMarketplaces(item.network_marketplaces);
      const res = await api.checkStockNetworkPrice(item.id, {
        applyToCost: false,
        marketplaces,
      });
      setRadarPrompt(item.network_search_query || item.name);
      setRadarStockId(String(item.id));
      setRadarMarketplaces(marketplaces);
      setRadarOutcome({
        prompt: item.network_search_query || item.name,
        stockItemId: item.id,
        results: res.marketplaceResults || [],
        bestQuote: res.quote
          ? {
              provider: res.quote.provider,
              foundPrice: res.quote.found_price,
              isPromotion: res.quote.is_promotion,
              discountPct: res.quote.discount_pct,
            }
          : null,
      });

      if (res.quote?.is_promotion) {
        showToast(
          `Promoção em ${res.quote.provider} para ${item.name}: ${formatBRL(res.quote.found_price)} (-${res.quote.discount_pct}%).`,
          'success'
        );
      } else {
        showToast(
          `Melhor cotação (${res.quote?.provider}) para ${item.name}: ${formatBRL(res.quote?.found_price)}`,
          'success'
        );
      }
      await onReload();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setCheckingId(null);
    }
  }

  async function handleCheckAll() {
    try {
      setCheckingAll(true);
      const res = await api.checkAllStockNetworkPrices(false);
      const ok = res.results.filter((r) => r.success).length;
      const fail = res.results.length - ok;
      showToast(
        `Busca em lote concluída: ${ok} atualizado(s)${fail > 0 ? `, ${fail} falha(s)` : ''}.`,
        ok > 0 ? 'success' : 'error'
      );
      await onReload();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setCheckingAll(false);
    }
  }

  async function handleApplyNetworkPrice(item) {
    try {
      const res = await api.applyNetworkPriceToStock(item.id);
      const count = res.suggestions?.length || 0;
      showToast(
        `Custo de "${item.name}" atualizado para ${formatBRL(item.last_network_price)}. ${
          count > 0 ? `${count} sugestão(ões) de preço criada(s).` : ''
        }`,
        'success'
      );
      await onReload();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function openQuotesHistory(item) {
    try {
      setQuotesModalItem(item);
      const res = await api.getStockQuotes(item.id);
      setQuotesList(res.quotes || []);
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    try {
      setDeleting(true);
      await api.deleteStockItem(deleteTarget.id);
      showToast('Item removido.', 'success');
      setDeleteTarget(null);
      await onReload();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <form onSubmit={handleRadarSearch} className="card radar-card">
        <div className="flex-between" style={{ marginBottom: 14 }}>
          <div>
            <h2 style={{ fontSize: '1.6rem' }}>Radar de preços por busca</h2>
            <p className="muted" style={{ margin: '4px 0 0' }}>
              Consulte valores e promoções de insumos no <strong>Mercado Livre</strong>,{' '}
              <strong>Shopee</strong> e <strong>Amazon</strong>.
            </p>
          </div>
        </div>

        <div className="form-grid" style={{ alignItems: 'end' }}>
          <div className="field field-span-2">
            <label>Termo de busca na rede *</label>
            <input
              className="input"
              required
              value={radarPrompt}
              onChange={(e) => setRadarPrompt(e.target.value)}
              placeholder="Ex: chocolate meio amargo 50% 1kg, leite condensado 395g..."
            />
          </div>

          <div className="field">
            <label>Vincular a insumo do estoque (opcional)</label>
            <select
              className="input"
              value={radarStockId}
              onChange={(e) => {
                const val = e.target.value;
                setRadarStockId(val);
                const found = stockItems.find((s) => String(s.id) === val);
                if (found) {
                  setRadarPrompt(found.network_search_query || found.name);
                  setRadarMarketplaces(parseItemMarketplaces(found.network_marketplaces));
                }
              }}
            >
              <option value="">Busca livre (sem vincular)</option>
              {stockItems.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({formatBRL(s.unit_cost)}/{s.unit})
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex-between" style={{ marginTop: 14 }}>
          <div className="flex-gap">
            <span className="muted" style={{ fontWeight: 600 }}>Fontes:</span>
            {MARKETPLACES.map((mp) => (
              <button
                key={mp.id}
                type="button"
                className={`chip ${radarMarketplaces.includes(mp.id) ? 'active' : ''}`}
                onClick={() => toggleMarketplace(radarMarketplaces, setRadarMarketplaces, mp.id)}
              >
                {mp.label}
              </button>
            ))}
          </div>

          <button type="submit" className="btn btn-primary" disabled={radarSearching}>
            <SearchIcon size={15} />
            {radarSearching ? 'Consultando marketplaces...' : 'Buscar valores na rede'}
          </button>
        </div>

        {radarOutcome && (
          <div style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--border)' }}>
            <div className="flex-between" style={{ marginBottom: 12 }}>
              <strong>Resultados para "{radarOutcome.prompt}"</strong>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setRadarOutcome(null)}
              >
                Limpar resultados
              </button>
            </div>

            <div className="kpi-grid" style={{ marginBottom: 0 }}>
              {radarOutcome.results.map((r) => {
                const isBest =
                  r.success &&
                  radarOutcome.bestQuote &&
                  r.provider === radarOutcome.bestQuote.provider &&
                  r.foundPrice === radarOutcome.bestQuote.foundPrice;

                return (
                  <div
                    key={r.marketplace}
                    className={`kpi-card radar-result-card ${isBest ? 'is-best' : ''}`}
                  >
                    <div>
                      <div className="flex-between">
                        <strong>{r.provider}</strong>
                        {isBest && <span className="badge badge-green">Melhor preço</span>}
                        {!isBest && r.isPromotion && (
                          <span className="badge badge-amber">Promo -{r.discountPct}%</span>
                        )}
                      </div>

                      {r.success ? (
                        <div style={{ marginTop: 8 }}>
                          <div className="kpi-value" style={{ fontSize: '1.55rem' }}>
                            {formatBRL(r.foundPrice)}
                          </div>
                          {r.priceNormalized && (
                            <div className="muted" style={{ fontSize: '0.8rem', marginTop: 2 }}>
                              Anúncio {r.detectedMeasureLabel ? `(${r.detectedMeasureLabel})` : ''}:{' '}
                              {formatBRL(r.listingPrice)} → convertido p/ {r.targetMeasureLabel || 'item'}
                            </div>
                          )}
                          {!r.priceNormalized && r.detectedMeasureLabel && (
                            <div className="muted" style={{ fontSize: '0.8rem', marginTop: 2 }}>
                              Embalagem detectada: {r.detectedMeasureLabel}
                            </div>
                          )}
                          {r.measureMismatch && (
                            <div style={{ marginTop: 4 }}>
                              <span className="badge badge-amber">
                                Medida diferente ({r.detectedMeasureLabel})
                              </span>
                            </div>
                          )}
                          {r.originalPrice && (
                            <div className="muted" style={{ textDecoration: 'line-through' }}>
                              De {formatBRL(r.originalPrice)} (-{r.discountPct}%)
                            </div>
                          )}
                          <div className="muted" style={{ marginTop: 4 }}>
                            {r.foundTitle}
                          </div>
                          {Array.isArray(r.candidates) && r.candidates.length > 1 && (
                            <div
                              className="muted"
                              style={{
                                marginTop: 8,
                                paddingTop: 6,
                                borderTop: '1px dashed var(--border)',
                                fontSize: '0.76rem',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 4,
                              }}
                            >
                              <span>Outras ofertas ranqueadas:</span>
                              {r.candidates.slice(1, 3).map((alt, idx) => (
                                <a
                                  key={`${r.marketplace}-alt-${idx}`}
                                  href={alt.sourceUrl || r.searchPageUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  style={{ color: 'inherit', textDecoration: 'underline' }}
                                >
                                  {formatBRL(alt.effectivePrice)} — {alt.title.slice(0, 48)}
                                  {alt.title.length > 48 ? '...' : ''}
                                </a>
                              ))}
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="muted" style={{ marginTop: 8 }}>
                          {r.error}
                        </div>
                      )}
                    </div>

                    <div className="flex-gap" style={{ marginTop: 8 }}>
                      <a
                        href={r.sourceUrl || r.searchPageUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="btn btn-secondary btn-sm"
                        style={{ textDecoration: 'none' }}
                      >
                        <ExternalLinkIcon size={13} />
                        {r.success ? 'Ver oferta' : `Abrir ${r.provider}`}
                      </a>
                      {r.success && !radarOutcome.stockItemId && (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => prefillNewStockFromQuote(r, radarOutcome.prompt)}
                        >
                          <PlusIcon size={13} />
                          Usar no estoque
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </form>

      {formOpen && (
        <form onSubmit={handleSubmit} className="card">
          <div className="flex-between" style={{ marginBottom: 14 }}>
            <div>
              <h2 style={{ fontSize: '1.55rem' }}>
                {editingId ? 'Editar produto no estoque' : 'Cadastrar produto no estoque'}
              </h2>
              <p className="muted" style={{ margin: '4px 0 0' }}>
                Defina o termo de busca e os marketplaces monitorados para acompanhamento automático.
              </p>
            </div>
            <button type="button" className="btn btn-secondary btn-sm" onClick={resetForm}>
              Fechar formulário
            </button>
          </div>

          <div className="form-grid">
            <div className="field">
              <label>Nome do produto / insumo *</label>
              <input
                className="input"
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="Ex: Chocolate Meio Amargo 50%"
              />
            </div>
            <div className="field">
              <label>SKU / Código</label>
              <input
                className="input"
                value={form.sku}
                onChange={(e) => setForm({ ...form, sku: e.target.value })}
                placeholder="INS-CHOC50"
              />
            </div>
            <div className="field">
              <label>Categoria</label>
              <input
                className="input"
                value={form.category}
                onChange={(e) => setForm({ ...form, category: e.target.value })}
              />
            </div>
            <div className="field">
              <label>Unidade de controle</label>
              <select
                className="input"
                value={form.unit}
                onChange={(e) => {
                  const nextUnit = e.target.value;
                  setForm((prev) => ({
                    ...prev,
                    unit: nextUnit,
                    packageWeightUnit:
                      !prev.packageWeight && WEIGHT_UNITS.includes(nextUnit)
                        ? nextUnit
                        : prev.packageWeightUnit,
                  }));
                }}
              >
                {STOCK_UNITS.map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Peso / medida por unidade (opcional)</label>
              <div className="flex-gap">
                <input
                  type="number"
                  step="0.001"
                  min="0.001"
                  className="input"
                  aria-label="Peso ou volume do item"
                  placeholder="Ex: 395 ou 1"
                  value={form.packageWeight}
                  onChange={(e) => setForm({ ...form, packageWeight: e.target.value })}
                />
                <select
                  className="input"
                  aria-label="Unidade do peso do item"
                  style={{ maxWidth: 96 }}
                  value={form.packageWeightUnit}
                  onChange={(e) => setForm({ ...form, packageWeightUnit: e.target.value })}
                >
                  {WEIGHT_UNITS.map((u) => (
                    <option key={u} value={u}>
                      {u}
                    </option>
                  ))}
                </select>
              </div>
              {(() => {
                const summary = formatMeasureSummary(form);
                if (!summary) return null;
                return (
                  <span className="muted" style={{ fontSize: '0.78rem', marginTop: 4 }}>
                    Embalagem: {summary.perItemText}
                    {summary.totalText
                      ? ` • ${summary.isContinuousControl ? 'Equivalência' : 'Total em estoque'}: ${summary.totalText}`
                      : ''}
                    {summary.normalizedCostText ? ` • ${summary.normalizedCostText}` : ''}
                  </span>
                );
              })()}
            </div>
            <div className="field">
              <label>Quantidade atual</label>
              <input
                type="number"
                step="0.001"
                className="input"
                value={form.quantity}
                onChange={(e) => setForm({ ...form, quantity: e.target.value })}
              />
            </div>
            <div className="field">
              <label>Estoque mínimo (alerta)</label>
              <input
                type="number"
                step="0.001"
                className="input"
                value={form.minQuantity}
                onChange={(e) => setForm({ ...form, minQuantity: e.target.value })}
              />
            </div>
            <div className="field">
              <label>Custo unitário atual (R$)</label>
              <input
                type="number"
                step="0.01"
                className="input"
                value={form.unitCost}
                onChange={(e) => setForm({ ...form, unitCost: e.target.value })}
              />
            </div>
            <div className="field">
              <label>Custo referência normal (R$)</label>
              <input
                type="number"
                step="0.01"
                className="input"
                value={form.referenceCost}
                onChange={(e) => setForm({ ...form, referenceCost: e.target.value })}
                placeholder="Opcional para detectar promoções"
              />
            </div>
            <div className="field">
              <label>Termo de busca na rede</label>
              <input
                className="input"
                value={form.networkSearchQuery}
                onChange={(e) => setForm({ ...form, networkSearchQuery: e.target.value })}
                placeholder="Ex: chocolate meio amargo 1kg"
              />
            </div>
            <div className="field">
              <label>URL específica do fornecedor (opcional)</label>
              <input
                className="input"
                value={form.networkSourceUrl}
                onChange={(e) => setForm({ ...form, networkSourceUrl: e.target.value })}
                placeholder="https://..."
              />
            </div>
          </div>

          <div className="flex-gap" style={{ marginTop: 14 }}>
            <span className="muted" style={{ fontWeight: 600 }}>Marketplaces monitorados:</span>
            {MARKETPLACES.map((mp) => (
              <button
                key={mp.id}
                type="button"
                className={`chip ${form.networkMarketplaces.includes(mp.id) ? 'active' : ''}`}
                onClick={() =>
                  toggleMarketplace(
                    form.networkMarketplaces,
                    (next) => setForm({ ...form, networkMarketplaces: next }),
                    mp.id
                  )
                }
              >
                {mp.label}
              </button>
            ))}
          </div>

          <div className="flex-between" style={{ marginTop: 14 }}>
            <div className="flex-gap">
              <label className="flex-gap" style={{ cursor: 'pointer', fontSize: '0.88rem' }}>
                <input
                  type="checkbox"
                  checked={form.autoSearchEnabled}
                  onChange={(e) => setForm({ ...form, autoSearchEnabled: e.target.checked })}
                />
                Incluir na busca automática na rede em lote
              </label>
              <label className="flex-gap" style={{ cursor: 'pointer', fontSize: '0.88rem' }}>
                <input
                  type="checkbox"
                  checked={form.allowNegativeStock}
                  onChange={(e) => setForm({ ...form, allowNegativeStock: e.target.checked })}
                />
                Permitir saldo negativo
              </label>
            </div>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Salvando...' : editingId ? 'Salvar alterações' : 'Cadastrar no estoque'}
            </button>
          </div>
        </form>
      )}

      <div className="card">
        <div className="flex-between" style={{ marginBottom: 16 }}>
          <div>
            <h2 style={{ fontSize: '1.6rem' }}>Estoque e monitoramento de preços</h2>
            <p className="muted" style={{ margin: '4px 0 0' }}>
              Consulte Mercado Livre, Shopee e Amazon para encontrar promoções e atualizar o custo dos insumos.
            </p>
          </div>
          <div className="flex-gap">
            {!formOpen && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  setEditingId(null);
                  setForm(EMPTY_FORM);
                  setFormOpen(true);
                }}
              >
                <PlusIcon size={15} />
                Novo insumo
              </button>
            )}
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => openMovementsHistory(null)}
            >
              Histórico geral
            </button>
            <button
              type="button"
              className="btn btn-success"
              disabled={checkingAll}
              onClick={handleCheckAll}
            >
              <SearchIcon size={15} />
              {checkingAll ? 'Consultando rede...' : 'Buscar todos na rede'}
            </button>
          </div>
        </div>

        {(() => {
          const lowItems = stockItems.filter(
            (item) => Number(item.quantity) <= Number(item.min_quantity)
          );
          if (lowItems.length === 0) return null;
          return (
            <StatusBanner tone="warning" className="track-status-banner">
              <strong>
                {lowItems.length} insumo(s) em alerta de estoque baixo ou zerado:
              </strong>{' '}
              {lowItems
                .slice(0, 4)
                .map((i) => `${i.name} (${i.quantity} ${i.unit})`)
                .join(', ')}
              {lowItems.length > 4 ? ` e mais ${lowItems.length - 4}.` : '.'}
            </StatusBanner>
          );
        })()}

        <ResponsiveDataView
          items={stockItems}
          keyExtractor={(item) => item.id}
          emptyTitle="Nenhum insumo cadastrado"
          emptyDescription="Clique em Novo insumo para controlar quantidades mínimas e buscar preços na rede."
          columns={[
            {
              key: 'name',
              header: 'Produto e busca',
              isTitle: true,
              cell: (item) => {
                const itemMps = parseItemMarketplaces(item.network_marketplaces);
                return (
                  <div>
                    <strong>{item.name}</strong>
                    <div className="muted">
                      {item.category}
                      {item.sku ? ` (${item.sku})` : ''}
                    </div>
                    <div className="muted">
                      Busca: "{item.network_search_query || item.name}"
                    </div>
                    <div className="flex-gap" style={{ marginTop: 6 }}>
                      {itemMps.map((mpId) => {
                        const meta = MARKETPLACES.find((m) => m.id === mpId);
                        return (
                          <span key={mpId} className="badge badge-neutral">
                            {meta?.badge || mpId}
                          </span>
                        );
                      })}
                    </div>
                  </div>
                );
              },
            },
            {
              key: 'quantity',
              header: 'Quantidade e peso',
              cell: (item) => {
                const isLow = Number(item.quantity) <= Number(item.min_quantity);
                const weightSummary = formatMeasureSummary({
                  unit: item.unit,
                  quantity: item.quantity,
                  unitCost: item.unit_cost,
                  packageWeight: item.package_weight,
                  packageWeightUnit: item.package_weight_unit,
                });
                return (
                  <div>
                    <div>
                      <strong className="tabular">
                        {Number(item.quantity).toFixed(2).replace(/\.00$/, '')} {item.unit}
                      </strong>
                      {weightSummary && (
                        <span className="muted" style={{ marginLeft: 6, fontSize: '0.82rem' }}>
                          ({weightSummary.perItemText}/{item.unit})
                        </span>
                      )}
                    </div>
                    {weightSummary?.totalText && (
                      <div className="muted" style={{ fontSize: '0.8rem' }}>
                        {weightSummary.isContinuousControl ? 'Equivalência' : 'Peso total'}:{' '}
                        <strong>{weightSummary.totalText}</strong>
                      </div>
                    )}
                    <div className="muted">
                      Mínimo: {item.min_quantity} {item.unit}
                    </div>
                    {isLow && <span className="badge badge-red">Estoque baixo</span>}
                    <div className="flex-gap" style={{ marginTop: 8 }}>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => handleMovement(item, 'IN')}
                      >
                        + Entrada
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => handleMovement(item, 'OUT')}
                      >
                        − Saída
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => handleMovement(item, 'LOSS')}
                      >
                        Perda / Ajuste
                      </button>
                    </div>
                  </div>
                );
              },
            },
            {
              key: 'cost',
              header: 'Custo atual',
              cell: (item) => {
                const weightSummary = formatMeasureSummary({
                  unit: item.unit,
                  quantity: item.quantity,
                  unitCost: item.unit_cost,
                  packageWeight: item.package_weight,
                  packageWeightUnit: item.package_weight_unit,
                });
                return (
                  <div>
                    <strong className="tabular">{formatBRL(item.unit_cost)}</strong> / {item.unit}
                    {weightSummary?.normalizedCostText && (
                      <div className="muted" style={{ fontSize: '0.8rem' }}>
                        Equivalente: {weightSummary.normalizedCostText}
                      </div>
                    )}
                    {item.reference_cost && (
                      <div className="muted">Referência: {formatBRL(item.reference_cost)}</div>
                    )}
                  </div>
                );
              },
            },
            {
              key: 'network',
              header: 'Última cotação na rede',
              cell: (item) =>
                item.last_network_price ? (
                  <div>
                    <div className="flex-gap">
                      <strong className="tabular">{formatBRL(item.last_network_price)}</strong>
                      {item.is_promotion_found && (
                        <span className="badge badge-green">
                          Promoção{' '}
                          {item.promotion_discount_pct > 0
                            ? `-${item.promotion_discount_pct}%`
                            : ''}
                        </span>
                      )}
                    </div>
                    {item.last_network_original_price && (
                      <div className="muted" style={{ textDecoration: 'line-through' }}>
                        De {formatBRL(item.last_network_original_price)}
                      </div>
                    )}
                    <div className="muted">
                      {item.last_network_source} em {formatDateTime(item.last_checked_at)}
                    </div>
                    {item.last_network_link && (
                      <a
                        href={item.last_network_link}
                        target="_blank"
                        rel="noreferrer"
                        style={{ fontSize: '0.8rem' }}
                      >
                        Ver oferta na rede
                      </a>
                    )}
                    {Number(item.last_network_price) !== Number(item.unit_cost) && (
                      <div style={{ marginTop: 6 }}>
                        <button
                          type="button"
                          className="btn btn-success btn-sm"
                          onClick={() => handleApplyNetworkPrice(item)}
                        >
                          Aplicar ao custo e sugerir
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <span className="muted">Ainda não consultado</span>
                ),
            },
            {
              key: 'actions',
              header: 'Ações',
              isActions: true,
              cell: (item) => (
                <div className="flex-gap">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={checkingId === item.id}
                    onClick={() => handleCheckNetwork(item)}
                  >
                    <SearchIcon size={13} />
                    {checkingId === item.id ? 'Buscando...' : 'Buscar na rede'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => openMovementsHistory(item)}
                  >
                    Movimentações
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => openQuotesHistory(item)}
                  >
                    Cotações
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => startEdit(item)}
                  >
                    Editar
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={() => setDeleteTarget(item)}
                  >
                    Excluir
                  </button>
                </div>
              ),
            },
          ]}
        />
      </div>

      {quotesModalItem && (
        <div className="modal-backdrop" onClick={() => setQuotesModalItem(null)}>
          <div
            className="modal-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="quotes-modal-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex-between" style={{ marginBottom: 14 }}>
              <h3 id="quotes-modal-title" style={{ fontSize: '1.4rem' }}>
                Histórico na rede: {quotesModalItem.name}
              </h3>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setQuotesModalItem(null)}
              >
                Fechar
              </button>
            </div>
            <ResponsiveDataView
              items={quotesList}
              keyExtractor={(q) => q.id}
              emptyTitle="Nenhuma cotação registrada ainda"
              emptyDescription="Execute uma busca na rede para registrar cotações históricas deste insumo."
              columns={[
                {
                  key: 'checked_at',
                  header: 'Data',
                  cell: (q) => formatDateTime(q.checked_at),
                },
                {
                  key: 'provider',
                  header: 'Fonte e oferta',
                  isTitle: true,
                  cell: (q) => (
                    <div>
                      <div>{q.provider}</div>
                      <div className="muted">{q.found_title}</div>
                    </div>
                  ),
                },
                {
                  key: 'price',
                  header: 'Preço',
                  cell: (q) => (
                    <div>
                      <strong className="tabular">{formatBRL(q.found_price)}</strong>
                      {q.original_price && (
                        <div className="muted">De {formatBRL(q.original_price)}</div>
                      )}
                    </div>
                  ),
                },
                {
                  key: 'status',
                  header: 'Status',
                  cell: (q) => (
                    <div className="flex-gap">
                      {q.is_promotion && (
                        <span className="badge badge-green">Promo -{q.discount_pct}%</span>
                      )}
                      {q.applied_to_cost && (
                        <span className="badge badge-blue">Aplicado</span>
                      )}
                      {!q.is_promotion && !q.applied_to_cost && (
                        <span className="muted">—</span>
                      )}
                    </div>
                  ),
                },
              ]}
            />
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={`Excluir "${deleteTarget?.name || ''}" do estoque?`}
        description="A remoção pode afetar fichas técnicas vinculadas a este insumo."
        confirmLabel="Excluir insumo"
        cancelLabel="Cancelar"
        tone="danger"
        loading={deleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={confirmDelete}
      />

      {movementTarget && (
        <div
          className="ui-dialog-backdrop"
          role="presentation"
          onClick={() => {
            if (!savingMovement) setMovementTarget(null);
          }}
        >
          <form
            className="ui-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="stock-movement-title"
            onSubmit={submitMovement}
            onClick={(e) => e.stopPropagation()}
          >
            <h2 id="stock-movement-title" className="ui-dialog-title">
              Movimentar estoque
            </h2>
            <p className="ui-dialog-desc">
              Insumo: <strong>{movementTarget.name}</strong> · Saldo atual:{' '}
              <strong className="tabular">
                {movementTarget.quantity} {movementTarget.unit}
              </strong>
            </p>
            <FormField label="Tipo de movimentação" required>
              <select
                className="input"
                value={movementType}
                onChange={(e) => {
                  setMovementType(e.target.value);
                  if (movementError) setMovementError('');
                }}
              >
                <option value="IN">Entrada (+)</option>
                <option value="OUT">Saída (−)</option>
                <option value="LOSS">Perda / Quebra (−)</option>
                <option value="ADJUSTMENT">Ajuste de inventário (±)</option>
              </select>
            </FormField>
            <FormField
              label={`Quantidade (${movementTarget.unit})`}
              hint={
                movementType === 'ADJUSTMENT'
                  ? 'Use valor positivo para somar ou negativo para subtrair.'
                  : undefined
              }
              required
              error={movementError}
            >
              <input
                type="number"
                step="0.001"
                required
                autoFocus
                className="input"
                value={movementQty}
                onChange={(e) => {
                  setMovementQty(e.target.value);
                  if (movementError) setMovementError('');
                }}
              />
            </FormField>
            <FormField
              label="Motivo / observação"
              required={movementType === 'LOSS' || movementType === 'ADJUSTMENT'}
              hint={
                movementType === 'LOSS' || movementType === 'ADJUSTMENT'
                  ? 'Obrigatório para rastreabilidade de perdas e ajustes.'
                  : 'Opcional (ex.: Compra fornecedor X).'
              }
            >
              <input
                className="input"
                value={movementReason}
                placeholder={
                  movementType === 'LOSS'
                    ? 'Ex: Validade vencida / quebra na produção'
                    : 'Ex: Nota fiscal ou conferência de prateleira'
                }
                onChange={(e) => {
                  setMovementReason(e.target.value);
                  if (movementError) setMovementError('');
                }}
              />
            </FormField>
            <div className="ui-dialog-actions">
              <Button
                variant="secondary"
                disabled={savingMovement}
                onClick={() => setMovementTarget(null)}
              >
                Cancelar
              </Button>
              <Button
                type="submit"
                variant={movementType === 'LOSS' ? 'danger' : 'primary'}
                loading={savingMovement}
              >
                Registrar movimentação
              </Button>
            </div>
          </form>
        </div>
      )}

      {movementsOpen && (
        <div className="modal-backdrop" onClick={() => setMovementsOpen(false)}>
          <div
            className="modal-card"
            style={{ maxWidth: 820 }}
            role="dialog"
            aria-modal="true"
            aria-labelledby="movements-modal-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex-between" style={{ marginBottom: 14 }}>
              <h3 id="movements-modal-title" style={{ fontSize: '1.4rem' }}>
                {movementsModalTitle}
              </h3>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setMovementsOpen(false)}
              >
                Fechar
              </button>
            </div>
            {loadingMovements ? (
              <p className="muted">Carregando histórico auditado...</p>
            ) : (
              <ResponsiveDataView
                items={movementsList}
                keyExtractor={(m) => m.id}
                emptyTitle="Nenhuma movimentação registrada"
                emptyDescription="Todas as entradas, saídas, perdas e ajustes ficam registrados aqui."
                columns={[
                  {
                    key: 'item',
                    header: 'Insumo e tipo',
                    isTitle: true,
                    cell: (m) => {
                      const meta = MOVEMENT_TYPE_META[m.movement_type] || {
                        label: m.movement_type,
                        badgeClass: 'badge-neutral',
                      };
                      return (
                        <div>
                          <strong>{m.stock_item_name}</strong>
                          <div className="flex-gap" style={{ marginTop: 4 }}>
                            <span className={`badge ${meta.badgeClass}`}>{meta.label}</span>
                            <span className="badge badge-neutral">{m.origin || 'MANUAL'}</span>
                          </div>
                        </div>
                      );
                    },
                  },
                  {
                    key: 'qty',
                    header: 'Variação / Saldo',
                    cell: (m) => (
                      <div className="tabular">
                        <strong
                          style={{
                            color: Number(m.quantity_delta) >= 0 ? 'var(--green)' : 'var(--red)',
                          }}
                        >
                          {Number(m.quantity_delta) >= 0 ? '+' : ''}
                          {m.quantity_delta} {m.stock_item_unit}
                        </strong>
                        {m.balance_before !== null && m.balance_before !== undefined && (
                          <div className="muted">
                            {m.balance_before} → {m.balance_after} {m.stock_item_unit}
                          </div>
                        )}
                      </div>
                    ),
                  },
                  {
                    key: 'actor',
                    header: 'Responsável / Motivo',
                    cell: (m) => (
                      <div>
                        <div>{m.actor_name || 'Sistema'}</div>
                        <div className="muted">{m.reason || '—'}</div>
                      </div>
                    ),
                  },
                  {
                    key: 'date',
                    header: 'Data',
                    cell: (m) => formatDateTime(m.created_at),
                  },
                ]}
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
}
