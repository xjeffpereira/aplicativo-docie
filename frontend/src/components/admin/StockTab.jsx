import React, { useEffect, useState } from 'react';
import { api } from '../../api/client.js';
import { formatBRL, formatDateTime } from '../../utils/format.js';
import { ExternalLinkIcon, PlusIcon, SearchIcon } from '../Icons.jsx';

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
  quantity: 0,
  minQuantity: 1,
  unitCost: 0,
  referenceCost: '',
  networkSearchQuery: '',
  networkSourceUrl: '',
  networkMarketplaces: [...ALL_MARKETPLACE_IDS],
  autoSearchEnabled: true,
};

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

  const [radarPrompt, setRadarPrompt] = useState('');
  const [radarMarketplaces, setRadarMarketplaces] = useState([...ALL_MARKETPLACE_IDS]);
  const [radarStockId, setRadarStockId] = useState('');
  const [radarSearching, setRadarSearching] = useState(false);
  const [radarOutcome, setRadarOutcome] = useState(null);

  useEffect(() => {
    if (!quotesModalItem) return;
    function handleKeyDown(e) {
      if (e.key === 'Escape') setQuotesModalItem(null);
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [quotesModalItem]);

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
      quantity: item.quantity,
      minQuantity: item.min_quantity,
      unitCost: item.unit_cost,
      referenceCost: item.reference_cost ?? '',
      networkSearchQuery: item.network_search_query || '',
      networkSourceUrl: item.network_source_url || '',
      networkMarketplaces: parseItemMarketplaces(item.network_marketplaces),
      autoSearchEnabled: item.auto_search_enabled,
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
                foundPrice: res.quote.found_price,
                isPromotion: res.quote.is_promotion,
                discountPct: res.quote.discount_pct,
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
    setEditingId(null);
    setForm({
      ...EMPTY_FORM,
      name: quoteResult.foundTitle?.slice(0, 80) || promptText,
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
      if (editingId) {
        const res = await api.updateStockItem(editingId, form);
        const sugCount = res.suggestions?.length || 0;
        showToast(
          sugCount > 0
            ? `Insumo atualizado e ${sugCount} sugestão(ões) de preço gerada(s).`
            : 'Insumo atualizado.',
          'success'
        );
      } else {
        await api.createStockItem(form);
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

  async function handleMovement(item, type) {
    const raw = window.prompt(
      `Informe a quantidade para ${type === 'IN' ? 'ENTRADA' : 'SAÍDA'} (${item.unit}):`,
      '1'
    );
    if (!raw) return;
    const qty = Number(raw.replace(',', '.'));
    if (!Number.isFinite(qty) || qty <= 0) {
      showToast('Quantidade inválida.', 'error');
      return;
    }
    try {
      await api.addStockMovement(item.id, { movementType: type, quantity: qty });
      showToast('Movimentação registrada.', 'success');
      await onReload();
    } catch (err) {
      showToast(err.message, 'error');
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

  async function handleDelete(item) {
    if (!window.confirm(`Excluir "${item.name}" do estoque?`)) return;
    try {
      await api.deleteStockItem(item.id);
      showToast('Item removido.', 'success');
      await onReload();
    } catch (err) {
      showToast(err.message, 'error');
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
                          {r.originalPrice && (
                            <div className="muted" style={{ textDecoration: 'line-through' }}>
                              De {formatBRL(r.originalPrice)} (-{r.discountPct}%)
                            </div>
                          )}
                          <div className="muted" style={{ marginTop: 4 }}>
                            {r.foundTitle}
                          </div>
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
              <label>Unidade (kg, g, L, un)</label>
              <input
                className="input"
                value={form.unit}
                onChange={(e) => setForm({ ...form, unit: e.target.value })}
              />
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
            <label className="flex-gap" style={{ cursor: 'pointer', fontSize: '0.88rem' }}>
              <input
                type="checkbox"
                checked={form.autoSearchEnabled}
                onChange={(e) => setForm({ ...form, autoSearchEnabled: e.target.checked })}
              />
              Incluir na busca automática na rede em lote
            </label>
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
              className="btn btn-success"
              disabled={checkingAll}
              onClick={handleCheckAll}
            >
              <SearchIcon size={15} />
              {checkingAll ? 'Consultando rede...' : 'Buscar todos na rede'}
            </button>
          </div>
        </div>

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Produto e busca</th>
                <th>Quantidade e mínimo</th>
                <th>Custo atual</th>
                <th>Última cotação na rede</th>
                <th>Ações</th>
              </tr>
            </thead>
            <tbody>
              {stockItems.map((item) => {
                const isLow = Number(item.quantity) <= Number(item.min_quantity);
                const itemMps = parseItemMarketplaces(item.network_marketplaces);
                return (
                  <tr key={item.id}>
                    <td>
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
                    </td>
                    <td>
                      <div>
                        <strong>
                          {Number(item.quantity).toFixed(2).replace(/\.00$/, '')} {item.unit}
                        </strong>
                      </div>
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
                      </div>
                    </td>
                    <td>
                      <strong>{formatBRL(item.unit_cost)}</strong> / {item.unit}
                      {item.reference_cost && (
                        <div className="muted">Referência: {formatBRL(item.reference_cost)}</div>
                      )}
                    </td>
                    <td>
                      {item.last_network_price ? (
                        <div>
                          <div className="flex-gap">
                            <strong>{formatBRL(item.last_network_price)}</strong>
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
                      )}
                    </td>
                    <td>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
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
                          onClick={() => openQuotesHistory(item)}
                        >
                          Histórico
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
                          onClick={() => handleDelete(item)}
                        >
                          Excluir
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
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
            {quotesList.length === 0 ? (
              <p className="muted">Nenhuma cotação registrada ainda.</p>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Data</th>
                      <th>Fonte e oferta</th>
                      <th>Preço</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {quotesList.map((q) => (
                      <tr key={q.id}>
                        <td>{formatDateTime(q.checked_at)}</td>
                        <td>
                          <div>{q.provider}</div>
                          <div className="muted">{q.found_title}</div>
                        </td>
                        <td>
                          <strong>{formatBRL(q.found_price)}</strong>
                          {q.original_price && (
                            <div className="muted">De {formatBRL(q.original_price)}</div>
                          )}
                        </td>
                        <td>
                          {q.is_promotion && (
                            <span className="badge badge-green">Promo -{q.discount_pct}%</span>
                          )}
                          {q.applied_to_cost && (
                            <span className="badge badge-blue" style={{ marginLeft: 4 }}>
                              Aplicado
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
