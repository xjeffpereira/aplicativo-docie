import React, { useEffect, useRef, useState } from 'react';
import { api } from '../../api/client.js';
import { formatBRL } from '../../utils/format.js';
import { ConfirmDialog, ResponsiveDataView } from '../ui';

const EMPTY_AREA = {
  neighborhood: '',
  city: 'São Paulo',
  deliveryFee: 8,
  freeShippingMinOrder: '',
  estimatedMinutes: 35,
  active: true,
  notes: '',
};

const FREE_DELIVERY_PRESETS = [
  { label: 'R$ 50', value: '50' },
  { label: 'R$ 80', value: '80' },
  { label: 'R$ 100', value: '100' },
  { label: 'R$ 120', value: '120' },
  { label: 'R$ 150', value: '150' },
  { label: 'Sem entrega grátis', value: '' },
];

const FALLBACK_UF_LIST = ['SP', 'RJ', 'MG', 'PR', 'SC', 'RS', 'BA', 'PE', 'CE', 'DF', 'GO', 'ES'];

export function ServiceAreasTab({ areas, onReload, showToast }) {
  const [form, setForm] = useState(EMPTY_AREA);
  const [editingId, setEditingId] = useState(null);
  const [saving, setSaving] = useState(false);

  const [ufOptions, setUfOptions] = useState(FALLBACK_UF_LIST.map((uf) => ({ uf, name: uf })));
  const [selectedUf, setSelectedUf] = useState('SP');
  const [municipalities, setMunicipalities] = useState([]);
  const [loadingCities, setLoadingCities] = useState(false);

  const [globalFreeMin, setGlobalFreeMin] = useState('80');
  const [onlyActiveAreas, setOnlyActiveAreas] = useState(true);
  const [applyingGlobal, setApplyingGlobal] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const statesLoadedRef = useRef(false);
  const citiesCacheRef = useRef(new Map());
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  async function ensureStatesLoaded() {
    if (statesLoadedRef.current) return;
    statesLoadedRef.current = true;
    try {
      const res = await api.getLocationStates();
      if (mountedRef.current && Array.isArray(res?.states) && res.states.length > 0) {
        setUfOptions(res.states);
      }
    } catch {
      statesLoadedRef.current = false;
    }
  }

  async function loadCitiesForUf(uf) {
    const cleanUf = String(uf || 'SP').toUpperCase();
    if (citiesCacheRef.current.has(cleanUf)) {
      setMunicipalities(citiesCacheRef.current.get(cleanUf));
      return;
    }
    try {
      setLoadingCities(true);
      const res = await api.getMunicipalitiesByUf(cleanUf);
      if (!mountedRef.current) return;
      const list = Array.isArray(res?.municipalities) ? res.municipalities : [];
      if (list.length > 0) {
        citiesCacheRef.current.set(cleanUf, list);
      }
      setMunicipalities(list);
    } catch {
      if (mountedRef.current) setMunicipalities([]);
    } finally {
      if (mountedRef.current) setLoadingCities(false);
    }
  }

  function startEdit(area) {
    setEditingId(area.id);
    setForm({
      neighborhood: area.neighborhood,
      city: area.city,
      deliveryFee: area.delivery_fee,
      freeShippingMinOrder: area.free_shipping_min_order ?? '',
      estimatedMinutes: area.estimated_minutes,
      active: area.active,
      notes: area.notes || '',
    });
  }

  function resetForm() {
    setEditingId(null);
    setForm(EMPTY_AREA);
  }

  async function handleApplyGlobalFreeDelivery(e) {
    e.preventDefault();
    try {
      setApplyingGlobal(true);
      const val = globalFreeMin === '' ? null : Number(globalFreeMin);
      const res = await api.setGlobalFreeDeliveryMin(val, onlyActiveAreas);
      showToast(
        val === null
          ? `Entrega grátis removida em ${res.updatedCount} bairro(s).`
          : `Entrega grátis acima de ${formatBRL(val)} aplicada em ${res.updatedCount} bairro(s).`,
        'success'
      );
      await onReload();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setApplyingGlobal(false);
    }
  }

  async function handleSubmit(e) {
    e.preventDefault();
    try {
      setSaving(true);
      const payload = {
        ...form,
        deliveryFee: Number(form.deliveryFee),
        freeShippingMinOrder:
          form.freeShippingMinOrder === '' ? null : Number(form.freeShippingMinOrder),
        estimatedMinutes: Number(form.estimatedMinutes),
      };

      if (editingId) {
        await api.updateServiceArea(editingId, payload);
        showToast('Área de atendimento atualizada.', 'success');
      } else {
        await api.createServiceArea(payload);
        showToast('Bairro adicionado à área de atendimento.', 'success');
      }
      resetForm();
      await onReload();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setSaving(false);
    }
  }

  async function toggleActive(area) {
    try {
      await api.updateServiceArea(area.id, { active: !area.active });
      showToast(
        `Atendimento em ${area.neighborhood} ${!area.active ? 'ativado' : 'desativado'}.`,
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
      await api.deleteServiceArea(deleteTarget.id);
      showToast('Bairro removido.', 'success');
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
      <form onSubmit={handleApplyGlobalFreeDelivery} className="card free-delivery-card">
        <div className="flex-between" style={{ marginBottom: 12 }}>
          <div>
            <h2 style={{ fontSize: '1.55rem' }}>Valor mínimo para entrega grátis</h2>
            <p className="muted" style={{ margin: '4px 0 0' }}>
              Defina um valor padrão para liberar <strong>entrega grátis</strong> na sacola do cliente, com opção de ajuste por bairro abaixo.
            </p>
          </div>
        </div>

        <div className="flex-gap" style={{ marginBottom: 14 }}>
          {FREE_DELIVERY_PRESETS.map((preset) => (
            <button
              key={preset.label}
              type="button"
              className={`chip ${String(globalFreeMin) === preset.value ? 'active' : ''}`}
              onClick={() => setGlobalFreeMin(preset.value)}
            >
              {preset.label}
            </button>
          ))}
        </div>

        <div className="flex-between" style={{ gap: 12 }}>
          <div className="flex-gap" style={{ flex: 1 }}>
            <div className="field" style={{ maxWidth: 230, flex: 1 }}>
              <label>Valor mínimo personalizado (R$)</label>
              <input
                type="number"
                step="0.01"
                min="0"
                className="input"
                value={globalFreeMin}
                onChange={(e) => setGlobalFreeMin(e.target.value)}
                placeholder="Deixe vazio para desativar"
              />
            </div>

            <label
              className="flex-gap"
              style={{ cursor: 'pointer', fontSize: '0.86rem', marginTop: 18 }}
            >
              <input
                type="checkbox"
                checked={onlyActiveAreas}
                onChange={(e) => setOnlyActiveAreas(e.target.checked)}
              />
              Aplicar apenas aos bairros ativos
            </label>
          </div>

          <button type="submit" className="btn btn-success" disabled={applyingGlobal}>
            {applyingGlobal ? 'Aplicando...' : 'Aplicar valor de entrega grátis'}
          </button>
        </div>
      </form>

      <form onSubmit={handleSubmit} className="card">
        <div className="flex-between" style={{ marginBottom: 14 }}>
          <div>
            <h2 style={{ fontSize: '1.55rem' }}>
              {editingId ? 'Editar bairro de entrega' : 'Definir área de atendimento por bairro'}
            </h2>
            <p className="muted" style={{ margin: '4px 0 0' }}>
              Configure os bairros atendidos, taxa de entrega calculada na sacola e regra opcional de frete grátis.
            </p>
          </div>
          {editingId && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={resetForm}>
              Cancelar edição
            </button>
          )}
        </div>

        <div className="form-grid">
          <div className="field">
            <label>Bairro *</label>
            <input
              className="input"
              required
              value={form.neighborhood}
              onChange={(e) => setForm({ ...form, neighborhood: e.target.value })}
              placeholder="Ex: Vila Madalena"
            />
          </div>
          <div className="field">
            <label>Cidade (IBGE {selectedUf})</label>
            <div className="flex-gap">
              <select
                aria-label="UF para sugestões IBGE"
                className="input"
                style={{ width: 92 }}
                value={selectedUf}
                onFocus={ensureStatesLoaded}
                onChange={(e) => {
                  const nextUf = e.target.value;
                  setSelectedUf(nextUf);
                  loadCitiesForUf(nextUf);
                }}
              >
                {ufOptions.map((st) => (
                  <option key={st.uf} value={st.uf}>
                    {st.uf}
                  </option>
                ))}
              </select>
              <input
                className="input"
                list="ibge-cities-list"
                value={form.city}
                onFocus={() => {
                  ensureStatesLoaded();
                  loadCitiesForUf(selectedUf);
                }}
                onChange={(e) => setForm({ ...form, city: e.target.value })}
                placeholder={loadingCities ? 'Carregando municípios...' : 'Digite ou selecione a cidade'}
              />
            </div>
            <datalist id="ibge-cities-list">
              {municipalities.map((m) => (
                <option key={m.id || m.name} value={m.name} />
              ))}
            </datalist>
          </div>
          <div className="field">
            <label>Taxa de entrega (R$) *</label>
            <input
              type="number"
              step="0.01"
              min="0"
              required
              className="input"
              value={form.deliveryFee}
              onChange={(e) => setForm({ ...form, deliveryFee: e.target.value })}
            />
          </div>
          <div className="field">
            <label>Entrega grátis a partir de (R$)</label>
            <input
              type="number"
              step="0.01"
              min="0"
              className="input"
              value={form.freeShippingMinOrder}
              onChange={(e) => setForm({ ...form, freeShippingMinOrder: e.target.value })}
              placeholder="Opcional"
            />
          </div>
          <div className="field">
            <label>Tempo estimado (min)</label>
            <input
              type="number"
              min="5"
              className="input"
              value={form.estimatedMinutes}
              onChange={(e) => setForm({ ...form, estimatedMinutes: e.target.value })}
            />
          </div>
          <div className="field">
            <label>Observações</label>
            <input
              className="input"
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
              placeholder="Ex: Entregas até 21h"
            />
          </div>
        </div>

        <div className="flex-between" style={{ marginTop: 14 }}>
          <label className="flex-gap" style={{ cursor: 'pointer', fontSize: '0.88rem' }}>
            <input
              type="checkbox"
              checked={form.active}
              onChange={(e) => setForm({ ...form, active: e.target.checked })}
            />
            Bairro ativo para pedidos
          </label>
          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? 'Salvando...' : editingId ? 'Salvar bairro' : 'Cadastrar bairro'}
          </button>
        </div>
      </form>

      <div className="card">
        <h2 style={{ marginBottom: 14, fontSize: '1.55rem' }}>Bairros cadastrados</h2>
        <ResponsiveDataView
          items={areas}
          keyExtractor={(area) => area.id}
          emptyTitle="Nenhum bairro cadastrado"
          emptyDescription="Cadastre um bairro acima para definir taxas e prazos de entrega."
          columns={[
            {
              key: 'neighborhood',
              header: 'Bairro e cidade',
              isTitle: true,
              cell: (area) => (
                <div>
                  <strong>{area.neighborhood}</strong>
                  <div className="muted">{area.city}</div>
                </div>
              ),
            },
            {
              key: 'fee',
              header: 'Taxa de entrega',
              cell: (area) => <strong className="tabular">{formatBRL(area.delivery_fee)}</strong>,
            },
            {
              key: 'free',
              header: 'Entrega grátis',
              cell: (area) =>
                area.free_shipping_min_order
                  ? `Acima de ${formatBRL(area.free_shipping_min_order)}`
                  : '—',
            },
            {
              key: 'eta',
              header: 'Prazo',
              cell: (area) => <span className="tabular">{area.estimated_minutes} min</span>,
            },
            {
              key: 'status',
              header: 'Status',
              cell: (area) => (
                <span className={`badge ${area.active ? 'badge-green' : 'badge-red'}`}>
                  {area.active ? 'Ativo' : 'Inativo'}
                </span>
              ),
            },
            {
              key: 'actions',
              header: 'Ações',
              isActions: true,
              cell: (area) => (
                <div className="flex-gap">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => toggleActive(area)}
                  >
                    {area.active ? 'Desativar' : 'Ativar'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => startEdit(area)}
                  >
                    Editar
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={() => setDeleteTarget(area)}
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
        title={`Excluir o bairro "${deleteTarget?.neighborhood || ''}"?`}
        description="Este bairro deixará de aparecer como opção de entrega na sacola."
        confirmLabel="Excluir bairro"
        cancelLabel="Cancelar"
        tone="danger"
        loading={deleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={confirmDelete}
      />
    </div>
  );
}
