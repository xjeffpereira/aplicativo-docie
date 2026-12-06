import React, { useRef, useState } from 'react';
import { api, resolveAssetUrl } from '../../api/client.js';
import { formatBRL } from '../../utils/format.js';
import { CameraIcon, MinusIcon, PatisserieMark, PlusIcon } from '../Icons.jsx';

const EMPTY_MENU_FORM = {
  name: '',
  category: 'Doces',
  description: '',
  salePrice: '',
  targetMarginPct: 60,
  preparedQuantity: 0,
  inventoryMode: 'HYBRID',
  imageUrl: '',
  available: true,
  featured: false,
  ingredients: [],
};

const INVENTORY_MODE_LABELS = {
  HYBRID: 'Híbrido',
  PREPARED_ONLY: 'Pronta-entrega',
  RECIPE_SHARED: 'Por insumos',
};

function readAndCompressImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Não foi possível ler a imagem selecionada.'));
    reader.onload = () => {
      const rawDataUrl = reader.result;
      if (file.type === 'image/gif') {
        resolve(rawDataUrl);
        return;
      }
      const img = new Image();
      img.onerror = () => resolve(rawDataUrl);
      img.onload = () => {
        const maxSize = 900;
        let { width, height } = img;
        if (width > maxSize || height > maxSize) {
          const ratio = Math.min(maxSize / width, maxSize / height);
          width = Math.round(width * ratio);
          height = Math.round(height * ratio);
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        const outputMime = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
        resolve(canvas.toDataURL(outputMime, 0.85));
      };
      img.src = rawDataUrl;
    };
    reader.readAsDataURL(file);
  });
}

export function MenuTab({ menuItems, stockItems, onReload, showToast }) {
  const [form, setForm] = useState(EMPTY_MENU_FORM);
  const [editingId, setEditingId] = useState(null);
  const [formOpen, setFormOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploadingImage, setUploadingImage] = useState(false);
  const fileInputRef = useRef(null);

  function startEdit(item) {
    setEditingId(item.id);
    setFormOpen(true);
    setForm({
      name: item.name,
      category: item.category,
      description: item.description || '',
      salePrice: item.sale_price,
      targetMarginPct: item.target_margin_pct,
      preparedQuantity: item.prepared_quantity ?? 0,
      inventoryMode: item.inventory_mode || 'HYBRID',
      imageUrl: item.image_url || '',
      available: item.available,
      featured: item.featured,
      ingredients: (item.ingredients || []).map((ing) => ({
        stockItemId: String(ing.stock_item_id),
        quantityRequired: ing.quantity_required,
      })),
    });
  }

  async function handleImageFileChange(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      showToast('Selecione um arquivo de imagem válido (JPG, PNG, WebP ou GIF).', 'error');
      return;
    }
    try {
      setUploadingImage(true);
      const dataUrl = await readAndCompressImage(file);
      const res = await api.uploadMenuImage(dataUrl);
      setForm((prev) => ({ ...prev, imageUrl: res.url }));
      showToast('Imagem importada com sucesso.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setUploadingImage(false);
    }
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
        preparedQuantity: Math.max(0, Math.round(Number(form.preparedQuantity) || 0)),
        ingredients: form.ingredients
          .filter((i) => i.stockItemId && Number(i.quantityRequired) > 0)
          .map((i) => ({
            stockItemId: Number(i.stockItemId),
            quantityRequired: Number(i.quantityRequired),
          })),
      };

      if (editingId) {
        await api.updateMenuItem(editingId, payload);
        showToast('Produto do cardápio atualizado.', 'success');
      } else {
        await api.createMenuItem(payload);
        showToast('Produto adicionado ao cardápio.', 'success');
      }
      resetForm();
      await onReload();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setSaving(false);
    }
  }

  async function adjustPrepared(item, delta) {
    try {
      await api.updateMenuPreparedQuantity(item.id, { delta });
      await onReload();
    } catch (err) {
      showToast(err.message, 'error');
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
              <h2 style={{ fontSize: '1.55rem' }}>
                {editingId ? 'Editar item do cardápio' : 'Cadastrar produto no cardápio'}
              </h2>
              <p className="muted" style={{ margin: '4px 0 0' }}>
                Vincule os insumos do estoque na ficha técnica para calcular o custo real e gerar sugestões de preço.
              </p>
            </div>
            <button type="button" className="btn btn-secondary btn-sm" onClick={resetForm}>
              Fechar formulário
            </button>
          </div>

          <div className="form-grid">
            <div className="field">
              <label>Nome do produto *</label>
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
              <label>Preço de venda (R$) *</label>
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
              <label>Margem alvo (%)</label>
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
            <div className="field">
              <label>Itens preparados (prontos)</label>
              <input
                type="number"
                step="1"
                min="0"
                className="input"
                value={form.preparedQuantity}
                onChange={(e) => setForm({ ...form, preparedQuantity: e.target.value })}
                placeholder="0"
              />
            </div>
            <div className="field">
              <label>Política de estoque multicanal</label>
              <select
                className="input"
                value={form.inventoryMode}
                onChange={(e) => setForm({ ...form, inventoryMode: e.target.value })}
              >
                <option value="HYBRID">Híbrido (prontos nos apps + encomenda na loja)</option>
                <option value="PREPARED_ONLY">Somente prontos (pronta-entrega)</option>
                <option value="RECIPE_SHARED">Compartilhado por insumos da receita</option>
              </select>
            </div>
          </div>

          <div className="field" style={{ marginTop: 12 }}>
            <label>Descrição para o cliente</label>
            <input
              className="input"
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              placeholder="Descrição atrativa do doce ou sobremesa"
            />
          </div>

          <div className="upload-dropzone">
            <div className="flex-gap" style={{ alignItems: 'center', gap: 14 }}>
              <div className="upload-thumb-box">
                {form.imageUrl ? (
                  <img
                    src={resolveAssetUrl(form.imageUrl)}
                    alt="Prévia do produto"
                    style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                  />
                ) : (
                  <CameraIcon size={24} />
                )}
              </div>

              <div style={{ flex: 1, minWidth: 200, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div className="flex-gap">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    style={{ display: 'none' }}
                    onChange={handleImageFileChange}
                  />
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={uploadingImage}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <CameraIcon size={14} />
                    {uploadingImage ? 'Importando...' : 'Importar imagem'}
                  </button>
                  {form.imageUrl && (
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      onClick={() => setForm({ ...form, imageUrl: '' })}
                    >
                      Remover imagem
                    </button>
                  )}
                </div>
                <input
                  className="input"
                  value={form.imageUrl}
                  onChange={(e) => setForm({ ...form, imageUrl: e.target.value })}
                  placeholder="Ou cole a URL de uma imagem (https://...)"
                />
              </div>
            </div>
          </div>

          <div className="flex-gap" style={{ marginTop: 14 }}>
            <label className="flex-gap" style={{ cursor: 'pointer', fontSize: '0.88rem' }}>
              <input
                type="checkbox"
                checked={form.available}
                onChange={(e) => setForm({ ...form, available: e.target.checked })}
              />
              Disponível para venda
            </label>
            <label
              className="flex-gap"
              style={{ cursor: 'pointer', fontSize: '0.88rem', marginLeft: 14 }}
            >
              <input
                type="checkbox"
                checked={form.featured}
                onChange={(e) => setForm({ ...form, featured: e.target.checked })}
              />
              Destaque no cardápio
            </label>
          </div>

          <div style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--border)' }}>
            <div className="flex-between" style={{ marginBottom: 10 }}>
              <strong>Ficha técnica (insumos do estoque por unidade)</strong>
              <button type="button" className="btn btn-secondary btn-sm" onClick={addIngredientRow}>
                <PlusIcon size={14} />
                Adicionar insumo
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
              {saving ? 'Salvando...' : editingId ? 'Salvar produto' : 'Cadastrar no cardápio'}
            </button>
          </div>
        </form>
      )}

      <div className="card">
        <div className="flex-between" style={{ marginBottom: 16 }}>
          <div>
            <h2 style={{ fontSize: '1.6rem' }}>Cardápio e saúde de margens</h2>
            <p className="muted" style={{ margin: '4px 0 0' }}>
              Controle disponibilidade, custo por ficha técnica e margem real de cada produto.
            </p>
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
              <PlusIcon size={15} />
              Novo produto
            </button>
          )}
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Produto</th>
                <th>Preparados</th>
                <th>Ficha técnica</th>
                <th>Custo calc.</th>
                <th>Venda e margem</th>
                <th>Preço sugerido</th>
                <th>Ações</th>
              </tr>
            </thead>
            <tbody>
              {menuItems.map((item) => (
                <tr key={item.id}>
                  <td>
                    <div className="flex-gap" style={{ alignItems: 'center', flexWrap: 'nowrap' }}>
                      <div className="menu-table-thumb">
                        {item.image_url ? (
                          <img
                            src={resolveAssetUrl(item.image_url)}
                            alt={item.name}
                            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                          />
                        ) : (
                          <PatisserieMark size={22} />
                        )}
                      </div>
                      <div>
                        <strong>{item.name}</strong>
                        <div className="muted">{item.category}</div>
                        <div className="flex-gap" style={{ marginTop: 4 }}>
                          <span className={`badge ${item.available ? 'badge-green' : 'badge-red'}`}>
                            {item.available ? 'Disponível' : 'Pausado'}
                          </span>
                          <span className="badge badge-neutral">
                            {INVENTORY_MODE_LABELS[item.inventory_mode] || 'Híbrido'}
                          </span>
                        </div>
                      </div>
                    </div>
                  </td>
                  <td>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <span
                        className={`badge ${
                          Number(item.prepared_quantity || 0) === 0
                            ? 'badge-neutral'
                            : Number(item.prepared_quantity) <= 3
                            ? 'badge-amber'
                            : 'badge-green'
                        }`}
                      >
                        {Number(item.prepared_quantity || 0)} pronto(s)
                      </span>
                      <div className="qty-control" style={{ width: 'fit-content' }}>
                        <button
                          type="button"
                          aria-label={`Diminuir preparados de ${item.name}`}
                          onClick={() => adjustPrepared(item, -1)}
                        >
                          <MinusIcon size={13} />
                        </button>
                        <span className="qty-value">{Number(item.prepared_quantity || 0)}</span>
                        <button
                          type="button"
                          aria-label={`Aumentar preparados de ${item.name}`}
                          onClick={() => adjustPrepared(item, 1)}
                        >
                          <PlusIcon size={13} />
                        </button>
                      </div>
                    </div>
                  </td>
                  <td>
                    {(item.ingredients || []).length === 0 ? (
                      <span className="muted">Sem receita</span>
                    ) : (
                      item.ingredients.map((ing) => (
                        <div key={ing.id} className="muted">
                          {ing.quantity_required} {ing.stock_unit} de {ing.stock_name}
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
                              ? 'var(--green)'
                              : Number(item.currentMarginPct) >= Number(item.target_margin_pct) - 10
                              ? 'var(--gold)'
                              : 'var(--red)',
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
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => toggleAvailability(item)}
                      >
                        {item.available ? 'Pausar' : 'Ativar'}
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
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
