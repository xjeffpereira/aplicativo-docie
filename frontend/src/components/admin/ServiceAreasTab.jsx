import React, { useState } from 'react';
import { api } from '../../api/client.js';
import { formatBRL } from '../../utils/format.js';

const EMPTY_AREA = {
  neighborhood: '',
  city: 'São Paulo',
  deliveryFee: 8,
  freeShippingMinOrder: '',
  estimatedMinutes: 35,
  active: true,
  notes: '',
};

export function ServiceAreasTab({ areas, onReload, showToast }) {
  const [form, setForm] = useState(EMPTY_AREA);
  const [editingId, setEditingId] = useState(null);
  const [saving, setSaving] = useState(false);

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
        showToast('Área de atendimento atualizada!', 'success');
      } else {
        await api.createServiceArea(payload);
        showToast('Bairro adicionado à área de atendimento!', 'success');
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

  async function handleDelete(area) {
    if (!window.confirm(`Excluir o bairro "${area.neighborhood}"?`)) return;
    try {
      await api.deleteServiceArea(area.id);
      showToast('Bairro removido.', 'success');
      await onReload();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <form onSubmit={handleSubmit} className="card">
        <div className="flex-between" style={{ marginBottom: 14 }}>
          <div>
            <h2>{editingId ? 'Editar Bairro / Frete' : 'Definir Área de Atendimento por Bairro'}</h2>
            <p className="muted">
              Defina os bairros atendidos, a taxa de entrega calculada no carrinho e a regra opcional de frete grátis.
            </p>
          </div>
          {editingId && (
            <button type="button" className="btn btn-secondary" onClick={resetForm}>
              Cancelar Edição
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
            <label>Cidade</label>
            <input
              className="input"
              value={form.city}
              onChange={(e) => setForm({ ...form, city: e.target.value })}
            />
          </div>
          <div className="field">
            <label>Valor do Frete (R$) *</label>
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
            <label>Frete Grátis a partir de (R$)</label>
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
            <label>Tempo Estimado (min)</label>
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
          <label className="flex-gap" style={{ cursor: 'pointer', fontSize: '0.9rem' }}>
            <input
              type="checkbox"
              checked={form.active}
              onChange={(e) => setForm({ ...form, active: e.target.checked })}
            />
            Bairro ativo para pedidos
          </label>
          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? 'Salvando...' : editingId ? 'Salvar Bairro' : 'Cadastrar Bairro'}
          </button>
        </div>
      </form>

      <div className="card">
        <h2 style={{ marginBottom: 14 }}>Bairros Cadastrados</h2>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Bairro / Cidade</th>
                <th>Frete</th>
                <th>Frete Grátis</th>
                <th>Prazo</th>
                <th>Status</th>
                <th>Ações</th>
              </tr>
            </thead>
            <tbody>
              {areas.map((area) => (
                <tr key={area.id}>
                  <td>
                    <strong>{area.neighborhood}</strong>
                    <div className="muted">{area.city}</div>
                  </td>
                  <td>
                    <strong>{formatBRL(area.delivery_fee)}</strong>
                  </td>
                  <td>
                    {area.free_shipping_min_order
                      ? `Acima de ${formatBRL(area.free_shipping_min_order)}`
                      : '—'}
                  </td>
                  <td>{area.estimated_minutes} min</td>
                  <td>
                    <span className={`badge ${area.active ? 'badge-green' : 'badge-red'}`}>
                      {area.active ? 'Ativo' : 'Inativo'}
                    </span>
                  </td>
                  <td>
                    <div className="flex-gap">
                      <button
                        className="btn btn-secondary btn-sm"
                        onClick={() => toggleActive(area)}
                      >
                        {area.active ? 'Desativar' : 'Ativar'}
                      </button>
                      <button className="btn btn-secondary btn-sm" onClick={() => startEdit(area)}>
                        Editar
                      </button>
                      <button className="btn btn-danger btn-sm" onClick={() => handleDelete(area)}>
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
