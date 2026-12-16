import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, resolveAssetUrl } from '../../api/client.js';
import { formatBRL } from '../../utils/format.js';
import { CameraIcon, MinusIcon, PatisserieMark, PlusIcon } from '../Icons.jsx';
import { ConfirmDialog, ResponsiveDataView } from '../ui';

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
  optionGroups: [],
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
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [categories, setCategories] = useState([]);
  const [categoriesOpen, setCategoriesOpen] = useState(false);
  const [catName, setCatName] = useState('');
  const [editingCatId, setEditingCatId] = useState(null);
  const [savingCat, setSavingCat] = useState(false);
  const [deleteCatTarget, setDeleteCatTarget] = useState(null);
  const fileInputRef = useRef(null);

  const loadCategories = useCallback(async () => {
    try {
      const res = await api.getCategories();
      setCategories(res.categories || []);
    } catch {
      // Categories list falls back silently to distinct item categories
    }
  }, []);

  useEffect(() => {
    loadCategories();
  }, [loadCategories]);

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
      optionGroups: (item.optionGroups || []).map((g) => ({
        name: g.name,
        required: Boolean(g.required),
        minSelect: g.min_select ?? 0,
        maxSelect: g.max_select ?? 1,
        items: (g.items || []).map((opt) => ({
          name: opt.name,
          priceDelta: opt.price_delta ?? 0,
          available: opt.available !== false,
        })),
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

  function addOptionGroup() {
    setForm((prev) => ({
      ...prev,
      optionGroups: [
        ...prev.optionGroups,
        {
          name: '',
          required: false,
          minSelect: 0,
          maxSelect: 1,
          items: [{ name: '', priceDelta: 0, available: true }],
        },
      ],
    }));
  }

  function updateOptionGroup(gIdx, patch) {
    setForm((prev) => ({
      ...prev,
      optionGroups: prev.optionGroups.map((g, i) => (i === gIdx ? { ...g, ...patch } : g)),
    }));
  }

  function removeOptionGroup(gIdx) {
    setForm((prev) => ({
      ...prev,
      optionGroups: prev.optionGroups.filter((_, i) => i !== gIdx),
    }));
  }

  function addOptionItem(gIdx) {
    setForm((prev) => ({
      ...prev,
      optionGroups: prev.optionGroups.map((g, i) =>
        i === gIdx
          ? { ...g, items: [...g.items, { name: '', priceDelta: 0, available: true }] }
          : g
      ),
    }));
  }

  function updateOptionItem(gIdx, oIdx, patch) {
    setForm((prev) => ({
      ...prev,
      optionGroups: prev.optionGroups.map((g, i) =>
        i === gIdx
          ? { ...g, items: g.items.map((opt, j) => (j === oIdx ? { ...opt, ...patch } : opt)) }
          : g
      ),
    }));
  }

  function removeOptionItem(gIdx, oIdx) {
    setForm((prev) => ({
      ...prev,
      optionGroups: prev.optionGroups.map((g, i) =>
        i === gIdx ? { ...g, items: g.items.filter((_, j) => j !== oIdx) } : g
      ),
    }));
  }

  async function handleSaveCategory(e) {
    e.preventDefault();
    if (!catName.trim()) return;
    try {
      setSavingCat(true);
      if (editingCatId) {
        await api.updateCategory(editingCatId, { name: catName.trim() });
        showToast('Categoria atualizada.', 'success');
      } else {
        await api.createCategory({ name: catName.trim() });
        showToast('Categoria criada.', 'success');
      }
      setCatName('');
      setEditingCatId(null);
      await Promise.all([loadCategories(), onReload()]);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setSavingCat(false);
    }
  }

  async function confirmDeleteCategory() {
    if (!deleteCatTarget) return;
    try {
      setDeleting(true);
      await api.deleteCategory(deleteCatTarget.id);
      showToast('Categoria removida.', 'success');
      setDeleteCatTarget(null);
      await loadCategories();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setDeleting(false);
    }
  }

  async function handleSubmit(e) {
    e.preventDefault();
    try {
      setSaving(true);
      const cleanOptionGroups = (form.optionGroups || [])
        .filter((g) => g.name && g.name.trim())
        .map((g) => ({
          name: g.name.trim(),
          required: Boolean(g.required),
          minSelect: Number(g.minSelect || 0),
          maxSelect: Math.max(1, Number(g.maxSelect || 1)),
          items: (g.items || [])
            .filter((opt) => opt.name && opt.name.trim())
            .map((opt) => ({
              name: opt.name.trim(),
              priceDelta: Number(opt.priceDelta || 0),
              available: opt.available !== false,
            })),
        }));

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
        optionGroups: cleanOptionGroups,
      };

      if (editingId) {
        await api.updateMenuItem(editingId, payload);
        showToast('Produto do cardápio atualizado.', 'success');
      } else {
        await api.createMenuItem(payload);
        showToast('Produto adicionado ao cardápio.', 'success');
      }
      resetForm();
      await Promise.all([onReload(), loadCategories()]);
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
      await api.updateMenuAvailability(item.id, !item.available);
      showToast(
        `${item.name} marcado como ${!item.available ? 'disponível' : 'indisponível'}.`,
        'success'
      );
      await onReload();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    try {
      setDeleting(true);
      await api.deleteMenuItem(deleteTarget.id);
      showToast('Item removido do cardápio.', 'success');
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
                list="menu-categories-list"
                className="input"
                value={form.category}
                onChange={(e) => setForm({ ...form, category: e.target.value })}
                placeholder="Ex: Brigadeiros"
              />
              <datalist id="menu-categories-list">
                {categories.map((cat) => (
                  <option key={cat.id} value={cat.name} />
                ))}
              </datalist>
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
                      {stock && (
                        <span className="muted tabular" style={{ minWidth: 72 }}>
                          {formatBRL(Number(stock.unit_cost) * Number(row.quantityRequired || 0))}
                        </span>
                      )}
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

          <div style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--border)' }}>
            <div className="flex-between" style={{ marginBottom: 10 }}>
              <strong>Adicionais e grupos de opções (opcional)</strong>
              <button type="button" className="btn btn-secondary btn-sm" onClick={addOptionGroup}>
                <PlusIcon size={14} />
                Adicionar grupo
              </button>
            </div>

            {form.optionGroups.length === 0 ? (
              <p className="muted">Nenhum grupo de adicionais configurado para este produto.</p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {form.optionGroups.map((group, gIdx) => (
                  <div
                    key={gIdx}
                    style={{
                      padding: 12,
                      border: '1px solid var(--border)',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--bg)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 10,
                    }}
                  >
                    <div className="form-grid">
                      <div className="field">
                        <label>Nome do grupo *</label>
                        <input
                          className="input"
                          value={group.name}
                          placeholder="Ex: Cobertura extra"
                          onChange={(e) => updateOptionGroup(gIdx, { name: e.target.value })}
                        />
                      </div>
                      <div className="field">
                        <label>Seleção mín. / máx.</label>
                        <div className="flex-gap">
                          <input
                            type="number"
                            min="0"
                            className="input"
                            style={{ width: 80 }}
                            value={group.minSelect}
                            onChange={(e) => updateOptionGroup(gIdx, { minSelect: e.target.value })}
                          />
                          <input
                            type="number"
                            min="1"
                            className="input"
                            style={{ width: 80 }}
                            value={group.maxSelect}
                            onChange={(e) => updateOptionGroup(gIdx, { maxSelect: e.target.value })}
                          />
                        </div>
                      </div>
                      <div className="field" style={{ justifyContent: 'flex-end' }}>
                        <div className="flex-between">
                          <label className="flex-gap" style={{ cursor: 'pointer', fontSize: '0.84rem' }}>
                            <input
                              type="checkbox"
                              checked={group.required}
                              onChange={(e) => {
                                const isReq = e.target.checked;
                                const nextMin = isReq
                                  ? Math.max(1, Number(group.minSelect || 0))
                                  : Number(group.minSelect || 0);
                                const nextMax = Math.max(nextMin || 1, Number(group.maxSelect || 1));
                                updateOptionGroup(gIdx, {
                                  required: isReq,
                                  minSelect: nextMin,
                                  maxSelect: nextMax,
                                });
                              }}
                            />
                            Obrigatório
                          </label>
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            onClick={() => removeOptionGroup(gIdx)}
                          >
                            Remover grupo
                          </button>
                        </div>
                      </div>
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {(group.items || []).map((opt, oIdx) => (
                        <div key={oIdx} className="ingredient-row">
                          <input
                            className="input ingredient-select"
                            placeholder="Nome da opção (ex: Granulado belga)"
                            value={opt.name}
                            onChange={(e) =>
                              updateOptionItem(gIdx, oIdx, { name: e.target.value })
                            }
                          />
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            className="input ingredient-qty"
                            placeholder="R$ acréscimo"
                            value={opt.priceDelta}
                            onChange={(e) =>
                              updateOptionItem(gIdx, oIdx, { priceDelta: e.target.value })
                            }
                          />
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            onClick={() => removeOptionItem(gIdx, oIdx)}
                          >
                            Remover
                          </button>
                        </div>
                      ))}
                      <div>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => addOptionItem(gIdx)}
                        >
                          <PlusIcon size={13} />
                          Nova opção neste grupo
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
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

      {categoriesOpen && (
        <div className="card">
          <div className="flex-between" style={{ marginBottom: 12 }}>
            <div>
              <h3 style={{ fontSize: '1.35rem' }}>Categorias do cardápio</h3>
              <p className="muted" style={{ margin: '4px 0 0' }}>
                Organize as seções exibidas na loja online.
              </p>
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setCategoriesOpen(false)}
            >
              Fechar categorias
            </button>
          </div>
          <form onSubmit={handleSaveCategory} className="flex-gap" style={{ marginBottom: 14 }}>
            <input
              className="input"
              style={{ flex: '1 1 220px' }}
              required
              placeholder="Nome da categoria (ex: Bolos no Pote)"
              value={catName}
              onChange={(e) => setCatName(e.target.value)}
            />
            <button type="submit" className="btn btn-primary btn-sm" disabled={savingCat}>
              {savingCat ? 'Salvando...' : editingCatId ? 'Atualizar categoria' : 'Criar categoria'}
            </button>
            {editingCatId && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  setEditingCatId(null);
                  setCatName('');
                }}
              >
                Cancelar
              </button>
            )}
          </form>
          <ResponsiveDataView
            items={categories}
            keyExtractor={(c) => c.id}
            emptyTitle="Nenhuma categoria cadastrada"
            columns={[
              {
                key: 'name',
                header: 'Categoria',
                isTitle: true,
                cell: (c) => (
                  <div>
                    <strong>{c.name}</strong>
                    <div className="muted">{c.slug}</div>
                  </div>
                ),
              },
              {
                key: 'count',
                header: 'Produtos',
                cell: (c) => <span className="tabular">{c.items_count ?? 0}</span>,
              },
              {
                key: 'actions',
                header: 'Ações',
                isActions: true,
                cell: (c) => (
                  <div className="flex-gap">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => {
                        setEditingCatId(c.id);
                        setCatName(c.name);
                      }}
                    >
                      Editar
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      onClick={() => setDeleteCatTarget(c)}
                    >
                      Excluir
                    </button>
                  </div>
                ),
              },
            ]}
          />
        </div>
      )}

      <div className="card">
        <div className="flex-between" style={{ marginBottom: 16 }}>
          <div>
            <h2 style={{ fontSize: '1.6rem' }}>Cardápio e saúde de margens</h2>
            <p className="muted" style={{ margin: '4px 0 0' }}>
              Controle disponibilidade, custo por ficha técnica e margem real de cada produto.
            </p>
          </div>
          <div className="flex-gap">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setCategoriesOpen((prev) => !prev)}
            >
              Categorias ({categories.length})
            </button>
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
        </div>
        <ResponsiveDataView
          items={menuItems}
          keyExtractor={(item) => item.id}
          emptyTitle="Nenhum produto cadastrado no cardápio"
          emptyDescription="Clique em Novo produto para adicionar itens e vincular fichas técnicas de insumos."
          columns={[
            {
              key: 'product',
              header: 'Produto',
              isTitle: true,
              cell: (item) => (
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
                      {(item.optionGroups || []).length > 0 && (
                        <span className="badge badge-purple">
                          {item.optionGroups.length} grupo(s) de adicionais
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              ),
            },
            {
              key: 'prepared',
              header: 'Preparados',
              cell: (item) => (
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
              ),
            },
            {
              key: 'recipe',
              header: 'Ficha técnica',
              cell: (item) =>
                (item.ingredients || []).length === 0 ? (
                  <span className="muted">Sem receita</span>
                ) : (
                  item.ingredients.map((ing) => (
                    <div key={ing.id} className="muted">
                      {ing.quantity_required} {ing.stock_unit} de {ing.stock_name}
                      {ing.line_cost !== undefined && (
                        <span className="tabular"> ({formatBRL(ing.line_cost)})</span>
                      )}
                    </div>
                  ))
                ),
            },
            {
              key: 'cost',
              header: 'Custo calc.',
              cell: (item) => <strong className="tabular">{formatBRL(item.calculatedCost)}</strong>,
            },
            {
              key: 'sale',
              header: 'Venda e margem',
              cell: (item) => (
                <div>
                  <div>
                    <strong className="tabular">{formatBRL(item.sale_price)}</strong>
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
                </div>
              ),
            },
            {
              key: 'suggested',
              header: 'Preço sugerido',
              cell: (item) => <strong className="tabular">{formatBRL(item.suggestedPrice)}</strong>,
            },
            {
              key: 'actions',
              header: 'Ações',
              isActions: true,
              cell: (item) => (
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

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={`Remover "${deleteTarget?.name || ''}"?`}
        description="O produto será removido do cardápio da loja."
        confirmLabel="Excluir produto"
        cancelLabel="Cancelar"
        tone="danger"
        loading={deleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={confirmDelete}
      />

      <ConfirmDialog
        open={Boolean(deleteCatTarget)}
        title={`Excluir a categoria "${deleteCatTarget?.name || ''}"?`}
        description="Só é possível excluir categorias sem produtos vinculados."
        confirmLabel="Excluir categoria"
        cancelLabel="Cancelar"
        tone="danger"
        loading={deleting}
        onCancel={() => setDeleteCatTarget(null)}
        onConfirm={confirmDeleteCategory}
      />
    </div>
  );
}
