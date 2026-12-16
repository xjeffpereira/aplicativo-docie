import React, { useState } from 'react';
import { api } from '../../api/client.js';
import { formatBRL, formatDateTime } from '../../utils/format.js';
import { ConfirmDialog, ResponsiveDataView } from '../ui';

const EMPTY_COUPON = {
  code: '',
  description: '',
  discountType: 'PERCENT',
  discountValue: 10,
  minOrderValue: 0,
  maxDiscountValue: '',
  maxUses: '',
  expiresAt: '',
  active: true,
};

export function CouponsTab({ coupons, onReload, showToast }) {
  const [form, setForm] = useState(EMPTY_COUPON);
  const [editingId, setEditingId] = useState(null);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);

  function startEdit(c) {
    setEditingId(c.id);
    setForm({
      code: c.code,
      description: c.description || '',
      discountType: c.discount_type,
      discountValue: c.discount_value,
      minOrderValue: c.min_order_value || 0,
      maxDiscountValue: c.max_discount_value ?? '',
      maxUses: c.max_uses ?? '',
      expiresAt: c.expires_at ? c.expires_at.slice(0, 16) : '',
      active: c.active,
    });
  }

  function resetForm() {
    setEditingId(null);
    setForm(EMPTY_COUPON);
  }

  async function handleSubmit(e) {
    e.preventDefault();
    try {
      setSaving(true);
      const payload = {
        ...form,
        code: form.code.trim().toUpperCase(),
        discountValue: Number(form.discountValue),
        minOrderValue: Number(form.minOrderValue || 0),
        maxDiscountValue: form.maxDiscountValue === '' ? null : Number(form.maxDiscountValue),
        maxUses: form.maxUses === '' ? null : Number(form.maxUses),
        expiresAt: form.expiresAt ? new Date(form.expiresAt).toISOString() : null,
      };

      if (editingId) {
        await api.updateCoupon(editingId, payload);
        showToast('Cupom atualizado.', 'success');
      } else {
        await api.createCoupon(payload);
        showToast('Cupom cadastrado.', 'success');
      }
      resetForm();
      await onReload();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setSaving(false);
    }
  }

  async function toggleActive(c) {
    try {
      await api.updateCoupon(c.id, { active: !c.active });
      showToast(`Cupom ${c.code} ${!c.active ? 'ativado' : 'desativado'}.`, 'success');
      await onReload();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    try {
      setDeleting(true);
      await api.deleteCoupon(deleteTarget.id);
      showToast('Cupom excluído.', 'success');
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
      <form onSubmit={handleSubmit} className="card">
        <div className="flex-between" style={{ marginBottom: 14 }}>
          <div>
            <h2 style={{ fontSize: '1.55rem' }}>
              {editingId ? 'Editar cupom' : 'Cadastrar cupom de desconto'}
            </h2>
            <p className="muted" style={{ margin: '4px 0 0' }}>
              Os cupons criados aqui podem ser aplicados diretamente pelo cliente na sacola.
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
            <label>Código do cupom *</label>
            <input
              className="input"
              style={{ textTransform: 'uppercase' }}
              required
              value={form.code}
              onChange={(e) => setForm({ ...form, code: e.target.value })}
              placeholder="Ex: DOCIE20"
            />
          </div>
          <div className="field">
            <label>Tipo de desconto</label>
            <select
              className="input"
              value={form.discountType}
              onChange={(e) => setForm({ ...form, discountType: e.target.value })}
            >
              <option value="PERCENT">Percentual (%)</option>
              <option value="FIXED">Valor fixo (R$)</option>
            </select>
          </div>
          <div className="field">
            <label>Valor do desconto *</label>
            <input
              type="number"
              step="0.01"
              min="0.01"
              required
              className="input"
              value={form.discountValue}
              onChange={(e) => setForm({ ...form, discountValue: e.target.value })}
            />
          </div>
          <div className="field">
            <label>Pedido mínimo (R$)</label>
            <input
              type="number"
              step="0.01"
              min="0"
              className="input"
              value={form.minOrderValue}
              onChange={(e) => setForm({ ...form, minOrderValue: e.target.value })}
            />
          </div>
          <div className="field">
            <label>Teto de desconto (R$ para %)</label>
            <input
              type="number"
              step="0.01"
              min="0"
              className="input"
              value={form.maxDiscountValue}
              onChange={(e) => setForm({ ...form, maxDiscountValue: e.target.value })}
              placeholder="Opcional"
            />
          </div>
          <div className="field">
            <label>Limite máximo de usos</label>
            <input
              type="number"
              min="1"
              className="input"
              value={form.maxUses}
              onChange={(e) => setForm({ ...form, maxUses: e.target.value })}
              placeholder="Ilimitado"
            />
          </div>
          <div className="field">
            <label>Validade (opcional)</label>
            <input
              type="datetime-local"
              className="input"
              value={form.expiresAt}
              onChange={(e) => setForm({ ...form, expiresAt: e.target.value })}
            />
          </div>
          <div className="field">
            <label>Descrição</label>
            <input
              className="input"
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              placeholder="Ex: Campanha de fim de semana"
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
            Cupom ativo
          </label>
          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? 'Salvando...' : editingId ? 'Salvar cupom' : 'Cadastrar cupom'}
          </button>
        </div>
      </form>

      <div className="card">
        <h2 style={{ marginBottom: 14, fontSize: '1.55rem' }}>Cupons cadastrados</h2>
        <ResponsiveDataView
          items={coupons}
          keyExtractor={(c) => c.id}
          emptyTitle="Nenhum cupom cadastrado"
          emptyDescription="Crie um cupom acima para oferecer descontos promocionais no carrinho."
          columns={[
            {
              key: 'code',
              header: 'Código',
              isTitle: true,
              cell: (c) => (
                <div>
                  <strong>{c.code}</strong>
                  <div className="muted">{c.description || '—'}</div>
                </div>
              ),
            },
            {
              key: 'discount',
              header: 'Desconto',
              cell: (c) => (
                <div>
                  <strong className="tabular">
                    {c.discount_type === 'PERCENT'
                      ? `${c.discount_value}%`
                      : formatBRL(c.discount_value)}
                  </strong>
                  {c.max_discount_value && (
                    <div className="muted">Teto: {formatBRL(c.max_discount_value)}</div>
                  )}
                </div>
              ),
            },
            {
              key: 'rules',
              header: 'Regras',
              cell: (c) => (
                <div>
                  <div>Mínimo: {formatBRL(c.min_order_value)}</div>
                  <div className="muted">
                    Expira: {c.expires_at ? formatDateTime(c.expires_at) : 'Sem validade'}
                  </div>
                </div>
              ),
            },
            {
              key: 'uses',
              header: 'Usos',
              cell: (c) => (
                <span className="tabular">
                  {c.used_count} {c.max_uses ? `/ ${c.max_uses}` : '(ilimitado)'}
                </span>
              ),
            },
            {
              key: 'status',
              header: 'Status',
              cell: (c) => (
                <span className={`badge ${c.active ? 'badge-green' : 'badge-red'}`}>
                  {c.active ? 'Ativo' : 'Inativo'}
                </span>
              ),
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
                    onClick={() => toggleActive(c)}
                  >
                    {c.active ? 'Desativar' : 'Ativar'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => startEdit(c)}
                  >
                    Editar
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={() => setDeleteTarget(c)}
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
        title={`Excluir o cupom "${deleteTarget?.code || ''}"?`}
        description="Clientes não poderão mais aplicar este código no checkout."
        confirmLabel="Excluir cupom"
        cancelLabel="Cancelar"
        tone="danger"
        loading={deleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={confirmDelete}
      />
    </div>
  );
}
