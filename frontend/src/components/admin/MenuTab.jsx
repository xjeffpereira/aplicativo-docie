import React, { useState } from 'react';
import { api } from '../../api/client.js';
import { formatBRL } from '../../utils/format.js';

const EMPTY_MENU_FORM = {
  name: '',
  category: 'Doces',
  description: '',
  salePrice: '',
  targetMarginPct: 60,
  available: true,
  featured: false,
  ingredients: [],
};

export function MenuTab({ menuItems, stockItems, onReload, showToast }) {
  const [form, setForm] = useState(EMPTY_MENU_FORM);
  const [editingId, setEditingId] = useState(null);
  const [formOpen, setFormOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  function startEdit(item) {
    setEditingId(item.id);
    setFormOpen(true);
    setForm({
      name: item.name,
      category: item.category,
      description: item.description || '',
      salePrice: item.sale_price,
      targetMarginPct: item.target_margin_pct,
      available: item.available,
      featured: item.featured,
      ingredients: (item.ingredients || []).map((ing) => ({
        stockItemId: String(ing.stock_item_id),
        quantityRequired: ing.quantity_required,
      })),
    });
  }

  function resetForm() {
    setEditingId(null);
    setFormOpen(false);
    setForm(EMPTY_MENU_FORM);
  }

  function addIngredientRow() {
    const firstStock = stockItems[0]?.id ? String(stockItems[0].id) : '';
    setForm((prev) => ({
      ...prev,
      ingredients: [...prev.ingredients, { stockItemId: firstStock, quantityRequired: 0.1 }],
    }));
  }

  function updateIngredientRow(idx, field, value) {
    setForm((prev) => ({
      ...prev,
      ingredients: prev.ingredients.map((row, i) => (i === idx ? { ...row, [field]: value } : row)),
    }));
  }

  function removeIngredientRow(idx) {
    setForm((prev) => ({
      ...prev,
      ingredients: prev.ingredients.filter((_, i) => i !== idx),
    }));
  }

  async function handleSubmit(e) {
    e.preventDefault();
    try {
      setSaving(true);
      const payload = {
        ...form,
        salePrice: Number(form.salePrice),
        targetMarginPct: Number(form.targetMarginPct),
        ingredients: form.ingredients
          .filter((i) => i.stockItemId && Number(i.quantityRequired) > 0)
          .map((i) => ({
            stockItemId: Number(i.stockItemId),
            quantityRequired: Number(i.quantityRequired),
          })),
      };

      if (editingId) {
        await api.updateMenuItem(editingId, payload);
        showToast('Produto do cardápio atualizado!', 'success');
      } else {
        await api.createMenuItem(payload);
        showToast('Produto adicionado ao cardápio!', 'success');
      }
      resetForm();
      await onReload();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setSaving(false);
    }
  }

  async function toggleAvailability(item) {
    try {
      await api.updateMenuItem(item.id, { available: !item.available });
      showToast(
        `${item.name} marcado como ${!item.available ? 'disponível' : 'indisponível'}.`,
        'success'
      );
      await onReload();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function handleDelete(item) {
    if (!window.confirm(`Remover "${item.name}" do cardápio?`)) return;
    try {
      await api.deleteMenuItem(item.id);
      showToast('Item removido do cardápio.', 'success');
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
            <h2>{editingId ? 'Editar Item do Cardápio' : 'Cadastrar Produto no Cardápio'}</h2>
            <p className="muted">
              Vincule os insumos do estoque na ficha técnica para calcular o custo real e gerar sugestões de preço.
            </p>
          </div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={resetForm}>
            Fechar Formulário
          </button>
        </div>

        <div className="form-grid">
          <div className="field">
            <label>Nome do Produto *</label>
            <input
              className="input"
              required
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="Ex: Caixa 6 Brigadeiros Belga"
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
            <label>Preço de Venda (R$) *</label>
            <input
              type="number"
              step="0.01"
              required
              className="input"
              value={form.salePrice}
              onChange={(e) => setForm({ ...form, salePrice: e.target.value })}
            />
          </div>
          <div className="field">
            <label>Margem Alvo (%)</label>
            <input
              type="number"
              step="1"
              min="5"
              max="90"
              className="input"
              value={form.targetMarginPct}
              onChange={(e) => setForm({ ...form, targetMarginPct: e.target.value })}
            />
          </div>
        </div>

        <div className="field" style={{ marginTop: 12 }}>
          <label>Descrição para o cliente</label>
          <input
            className="input"
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
            placeholder="Descrição atrativa do doce/produto"
          />
        </div>

        <div className="flex-gap" style={{ marginTop: 12 }}>
          <label className="flex-gap" style={{ cursor: 'pointer', fontSize: '0.9rem' }}>
            <input
              type="checkbox"
              checked={form.available}
              onChange={(e) => setForm({ ...form, available: e.target.checked })}
            />
            Disponível para venda
          </label>
          <label className="flex-gap" style={{ cursor: 'pointer', fontSize: '0.9rem', marginLeft: 14 }}>
            <input
              type="checkbox"
              checked={form.featured}
              onChange={(e) => setForm({ ...form, featured: e.target.checked })}
            />
            Destaque no cardápio
          </label>
        </div>

        {/* Ficha Técnica */}
        <div style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--border)' }}>
          <div className="flex-between" style={{ marginBottom: 10 }}>
            <strong>Ficha Técnica (Insumos do Estoque usados por unidade)</strong>
            <button type="button" className="btn btn-secondary btn-sm" onClick={addIngredientRow}>
              + Adicionar Insumo
            </button>
          </div>

          {form.ingredients.length === 0 ? (
            <p className="muted">Nenhum insumo vinculado ainda.</p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {form.ingredients.map((row, idx) => {
                const stock = stockItems.find((s) => String(s.id) === String(row.stockItemId));
                return (
                  <div key={idx} className="ingredient-row">
                    <select
                      className="input ingredient-select"
                      value={row.stockItemId}
                      onChange={(e) => updateIngredientRow(idx, 'stockItemId', e.target.value)}
                    >
                      {stockItems.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} ({formatBRL(s.unit_cost)}/{s.unit})
                        </option>
                      ))}
                    </select>
                    <input
                      type="number"
                      step="0.0001"
                      className="input ingredient-qty"
                      value={row.quantityRequired}
                      onChange={(e) => updateIngredientRow(idx, 'quantityRequired', e.target.value)}
                      placeholder="Qtd"
                    />
                    <span className="muted" style={{ minWidth: 36 }}>
                      {stock?.unit || ''}
                    </span>
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      onClick={() => removeIngredientRow(idx)}
                    >
                      Remover
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div style={{ marginTop: 16, display: 'flex', justifyContent: 'flex-end' }}>
          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? 'Salvando...' : editingId ? 'Salvar Produto' : 'Cadastrar no Cardápio'}
          </button>
        </div>
      </form>
      )}

      {/* Tabela do Cardápio */}
      <div className="card">
        <div className="flex-between" style={{ marginBottom: 14 }}>
          <div>
            <h2>Cardápio & Saúde de Margens</h2>
            <p className="muted">Controle disponibilidade, custo por ficha técnica e margem real de cada produto.</p>
          </div>
          {!formOpen && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                setEditingId(null);
                setForm(EMPTY_MENU_FORM);
                setFormOpen(true);
              }}
            >
              + Novo Produto
            </button>
          )}
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Produto</th>
                <th>Ficha Técnica</th>
                <th>Custo Calc.</th>
                <th>Venda / Margem</th>
                <th>Preço Sugerido</th>
                <th>Ações</th>
              </tr>
            </thead>
            <tbody>
              {menuItems.map((item) => (
                <tr key={item.id}>
                  <td>
                    <strong>{item.name}</strong>
                    <div className="muted">{item.category}</div>
                    <div style={{ marginTop: 4 }}>
                      <span className={`badge ${item.available ? 'badge-green' : 'badge-red'}`}>
                        {item.available ? 'Disponível' : 'Pausado'}
                      </span>
                    </div>
                  </td>
                  <td>
                    {(item.ingredients || []).length === 0 ? (
                      <span className="muted">Sem receita</span>
                    ) : (
                      item.ingredients.map((ing) => (
                        <div key={ing.id} className="muted">
                          • {ing.quantity_required} {ing.stock_unit} de {ing.stock_name}
                        </div>
                      ))
                    )}
                  </td>
                  <td>
                    <strong>{formatBRL(item.calculatedCost)}</strong>
                  </td>
                  <td>
                    <div>
                      <strong>{formatBRL(item.sale_price)}</strong>
                    </div>
                    <div className="muted">
                      Margem: <strong>{item.currentMarginPct}%</strong> (alvo {item.target_margin_pct}%)
                    </div>
                    <div className="margin-bar">
                      <div
                        className="margin-bar-fill"
                        style={{
                          width: `${Math.max(0, Math.min(100, Number(item.currentMarginPct)))}%`,
                          background:
                            Number(item.currentMarginPct) >= Number(item.target_margin_pct)
                              ? '#16a34a'
                              : Number(item.currentMarginPct) >= Number(item.target_margin_pct) - 10
                              ? '#d97706'
                              : '#dc2626',
                        }}
                      />
                    </div>
                  </td>
                  <td>
                    <strong>{formatBRL(item.suggestedPrice)}</strong>
                  </td>
                  <td>
                    <div className="flex-gap">
                      <button
                        className="btn btn-secondary btn-sm"
                        onClick={() => toggleAvailability(item)}
                      >
                        {item.available ? 'Pausar' : 'Ativar'}
                      </button>
                      <button className="btn btn-secondary btn-sm" onClick={() => startEdit(item)}>
                        Editar
                      </button>
                      <button className="btn btn-danger btn-sm" onClick={() => handleDelete(item)}>
                        Excluir
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
