import React, { useState } from 'react';
import { api } from '../../api/client.js';
import { formatBRL, formatDateTime } from '../../utils/format.js';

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
  autoSearchEnabled: true,
};

export function StockTab({ stockItems, onReload, showToast }) {
  const [form, setForm] = useState(EMPTY_FORM);
  const [editingId, setEditingId] = useState(null);
  const [formOpen, setFormOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [checkingId, setCheckingId] = useState(null);
  const [checkingAll, setCheckingAll] = useState(false);
  const [quotesModalItem, setQuotesModalItem] = useState(null);
  const [quotesList, setQuotesList] = useState([]);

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
      autoSearchEnabled: item.auto_search_enabled,
    });
  }

  function resetForm() {
    setEditingId(null);
    setFormOpen(false);
    setForm(EMPTY_FORM);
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
            ? `Insumo atualizado e ${sugCount} sugestão(ões) de preço gerada(s)!`
            : 'Insumo atualizado!',
          'success'
        );
      } else {
        await api.createStockItem(form);
        showToast('Produto cadastrado no estoque!', 'success');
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
      showToast('Movimentação registrada!', 'success');
      await onReload();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function handleCheckNetwork(item) {
    try {
      setCheckingId(item.id);
      const res = await api.checkStockNetworkPrice(item.id, false);
      if (res.quote?.is_promotion) {
        showToast(
          `Promoção encontrada para ${item.name}: ${formatBRL(res.quote.found_price)} (-${res.quote.discount_pct}%)!`,
          'success'
        );
      } else {
        showToast(
          `Cotação atualizada para ${item.name}: ${formatBRL(res.quote.found_price)}`,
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
        `Custo de "${item.name}" atualizado para ${formatBRL(item.last_network_price)}! ${
          count > 0 ? `${count} sugestão(ões) de preço no cardápio criada(s).` : ''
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
      {formOpen && (
      <form onSubmit={handleSubmit} className="card">
        <div className="flex-between" style={{ marginBottom: 14 }}>
          <div>
            <h2>{editingId ? 'Editar Produto no Estoque' : 'Cadastrar Produto no Estoque'}</h2>
            <p className="muted">
              Informe um termo de busca ou URL para consultar automaticamente preços e promoções na rede.
            </p>
          </div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={resetForm}>
            Fechar Formulário
          </button>
        </div>

        <div className="form-grid">
          <div className="field">
            <label>Nome do Produto / Insumo *</label>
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
            <label>Quantidade Atual</label>
            <input
              type="number"
              step="0.001"
              className="input"
              value={form.quantity}
              onChange={(e) => setForm({ ...form, quantity: e.target.value })}
            />
          </div>
          <div className="field">
            <label>Estoque Mínimo (Alerta)</label>
            <input
              type="number"
              step="0.001"
              className="input"
              value={form.minQuantity}
              onChange={(e) => setForm({ ...form, minQuantity: e.target.value })}
            />
          </div>
          <div className="field">
            <label>Custo Unitário Atual (R$)</label>
            <input
              type="number"
              step="0.01"
              className="input"
              value={form.unitCost}
              onChange={(e) => setForm({ ...form, unitCost: e.target.value })}
            />
          </div>
          <div className="field">
            <label>Custo Referência Normal (R$)</label>
            <input
              type="number"
              step="0.01"
              className="input"
              value={form.referenceCost}
              onChange={(e) => setForm({ ...form, referenceCost: e.target.value })}
              placeholder="Opcional p/ detectar promo"
            />
          </div>
          <div className="field">
            <label>Termo de Busca Automática na Rede</label>
            <input
              className="input"
              value={form.networkSearchQuery}
              onChange={(e) => setForm({ ...form, networkSearchQuery: e.target.value })}
              placeholder="Ex: chocolate meio amargo 1kg"
            />
          </div>
          <div className="field">
            <label>URL Específica do Fornecedor (Opcional)</label>
            <input
              className="input"
              value={form.networkSourceUrl}
              onChange={(e) => setForm({ ...form, networkSourceUrl: e.target.value })}
              placeholder="https://..."
            />
          </div>
        </div>

        <div className="flex-between" style={{ marginTop: 14 }}>
          <label className="flex-gap" style={{ cursor: 'pointer', fontSize: '0.9rem' }}>
            <input
              type="checkbox"
              checked={form.autoSearchEnabled}
              onChange={(e) => setForm({ ...form, autoSearchEnabled: e.target.checked })}
            />
            Incluir na busca automática na rede em lote
          </label>
          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? 'Salvando...' : editingId ? 'Salvar Alterações' : 'Cadastrar no Estoque'}
          </button>
        </div>
      </form>
      )}

      {/* Lista de Estoque + Cotações na Rede */}
      <div className="card">
        <div className="flex-between" style={{ marginBottom: 14 }}>
          <div>
            <h2>Estoque & Radar de Preços na Rede</h2>
            <p className="muted">
              Consulte preços na rede para encontrar promoções e atualizar o custo dos produtos do cardápio.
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
                + Novo Insumo
              </button>
            )}
            <button
              className="btn btn-success"
              disabled={checkingAll}
              onClick={handleCheckAll}
            >
              {checkingAll ? 'Consultando rede...' : '🔎 Buscar Todos na Rede'}
            </button>
          </div>
        </div>

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Produto</th>
                <th>Qtd / Mínimo</th>
                <th>Custo Atual</th>
                <th>Última Cotação na Rede</th>
                <th>Ações</th>
              </tr>
            </thead>
            <tbody>
              {stockItems.map((item) => {
                const isLow = Number(item.quantity) <= Number(item.min_quantity);
                return (
                  <tr key={item.id}>
                    <td>
                      <strong>{item.name}</strong>
                      <div className="muted">
                        {item.category} {item.sku ? `• ${item.sku}` : ''}
                      </div>
                      <div className="muted">Busca: "{item.network_search_query || item.name}"</div>
                    </td>
                    <td>
                      <div>
                        <strong>
                          {Number(item.quantity).toFixed(2).replace(/\.00$/, '')} {item.unit}
                        </strong>
                      </div>
                      <div className="muted">Mín: {item.min_quantity} {item.unit}</div>
                      {isLow && <span className="badge badge-red">Estoque Baixo</span>}
                      <div className="flex-gap" style={{ marginTop: 6 }}>
                        <button
                          className="btn btn-secondary btn-sm"
                          onClick={() => handleMovement(item, 'IN')}
                        >
                          + Entrada
                        </button>
                        <button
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
                        <div className="muted">Ref: {formatBRL(item.reference_cost)}</div>
                      )}
                    </td>
                    <td>
                      {item.last_network_price ? (
                        <div>
                          <div className="flex-gap">
                            <strong>{formatBRL(item.last_network_price)}</strong>
                            {item.is_promotion_found && (
                              <span className="badge badge-green">
                                Promoção {item.promotion_discount_pct > 0 ? `-${item.promotion_discount_pct}%` : ''}
                              </span>
                            )}
                          </div>
                          {item.last_network_original_price && (
                            <div className="muted" style={{ textDecoration: 'line-through' }}>
                              De {formatBRL(item.last_network_original_price)}
                            </div>
                          )}
                          <div className="muted">
                            {item.last_network_source} • {formatDateTime(item.last_checked_at)}
                          </div>
                          {item.last_network_link && (
                            <a
                              href={item.last_network_link}
                              target="_blank"
                              rel="noreferrer"
                              style={{ fontSize: '0.8rem', color: 'var(--accent)' }}
                            >
                              Ver oferta na rede
                            </a>
                          )}
                          {Number(item.last_network_price) !== Number(item.unit_cost) && (
                            <div style={{ marginTop: 6 }}>
                              <button
                                className="btn btn-success btn-sm"
                                onClick={() => handleApplyNetworkPrice(item)}
                              >
                                Aplicar ao custo & gerar sugestão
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
                          className="btn btn-primary btn-sm"
                          disabled={checkingId === item.id}
                          onClick={() => handleCheckNetwork(item)}
                        >
                          {checkingId === item.id ? 'Buscando...' : 'Buscar na Rede'}
                        </button>
                        <button
                          className="btn btn-secondary btn-sm"
                          onClick={() => openQuotesHistory(item)}
                        >
                          Histórico
                        </button>
                        <button
                          className="btn btn-secondary btn-sm"
                          onClick={() => startEdit(item)}
                        >
                          Editar
                        </button>
                        <button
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
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="flex-between" style={{ marginBottom: 14 }}>
              <h3>Histórico na Rede — {quotesModalItem.name}</h3>
              <button className="btn btn-secondary btn-sm" onClick={() => setQuotesModalItem(null)}>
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
                      <th>Fonte / Oferta</th>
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
