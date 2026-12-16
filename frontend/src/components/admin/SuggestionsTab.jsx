import React, { useState } from 'react';
import { api } from '../../api/client.js';
import { formatBRL, formatDateTime, SUGGESTION_TYPE_META } from '../../utils/format.js';
import { ResponsiveDataView } from '../ui';

export function SuggestionsTab({ suggestions, onReload, showToast }) {
  const [scanning, setScanning] = useState(false);
  const [customPrices, setCustomPrices] = useState({});

  async function handleScan() {
    try {
      setScanning(true);
      const res = await api.scanSuggestions();
      showToast(
        `Varredura concluída: ${res.createdCount} sugestão(ões) pendente(s) gerada(s).`,
        'success'
      );
      await onReload();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setScanning(false);
    }
  }

  async function handleApply(sug) {
    const override = customPrices[sug.id];
    const finalPrice = override ? Number(override) : Number(sug.suggested_sale_price);
    try {
      await api.applySuggestion(sug.id, finalPrice);
      showToast(`Preço de "${sug.menu_item_name}" atualizado para ${formatBRL(finalPrice)}.`, 'success');
      await onReload();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function handleDismiss(sug) {
    try {
      await api.dismissSuggestion(sug.id);
      showToast('Sugestão descartada.', 'success');
      await onReload();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  return (
    <div className="card">
      <div className="flex-between" style={{ marginBottom: 16 }}>
        <div>
          <h2 style={{ fontSize: '1.6rem' }}>Sugestões de alteração de preço</h2>
          <p className="muted" style={{ margin: '4px 0 0' }}>
            Geradas automaticamente quando um insumo do estoque entra em promoção na rede ou tem alteração de custo.
          </p>
        </div>
        <button type="button" className="btn btn-primary" disabled={scanning} onClick={handleScan}>
          {scanning ? 'Analisando margens...' : 'Analisar custos e margens'}
        </button>
      </div>

      <ResponsiveDataView
        items={suggestions}
        keyExtractor={(sug) => sug.id}
        emptyTitle="Nenhuma sugestão pendente no momento"
        emptyDescription="Todos os preços do cardápio estão alinhados com suas margens alvo."
        columns={[
          {
            key: 'product',
            header: 'Produto do cardápio',
            isTitle: true,
            cell: (sug) => (
              <div>
                <strong>{sug.menu_item_name}</strong>
                <div className="muted">Margem alvo: {sug.target_margin_pct}%</div>
                <div className="muted">{formatDateTime(sug.created_at)}</div>
              </div>
            ),
          },
          {
            key: 'reason',
            header: 'Tipo e motivo',
            cell: (sug) => {
              const meta = SUGGESTION_TYPE_META[sug.suggestion_type] || {
                label: sug.suggestion_type,
                color: 'badge-neutral',
              };
              return (
                <div>
                  <span className={`badge ${meta.color}`} style={{ marginBottom: 6 }}>
                    {meta.label}
                  </span>
                  <div style={{ fontSize: '0.88rem' }}>{sug.reason}</div>
                </div>
              );
            },
          },
          {
            key: 'cost',
            header: 'Custo anterior e novo',
            cell: (sug) => (
              <div className="tabular">
                De {formatBRL(sug.previous_cost)} para{' '}
                <strong>{formatBRL(sug.new_cost)}</strong>
              </div>
            ),
          },
          {
            key: 'price',
            header: 'Preço atual e sugerido',
            cell: (sug) => (
              <div>
                <div>
                  Atual: <strong className="tabular">{formatBRL(sug.live_sale_price)}</strong>
                </div>
                <div
                  className="tabular"
                  style={{
                    color: Number(sug.price_diff) > 0 ? 'var(--red)' : 'var(--green)',
                    fontWeight: 600,
                  }}
                >
                  Sugerido: {formatBRL(sug.suggested_sale_price)} ({Number(sug.price_diff) > 0 ? '+' : ''}
                  {sug.price_diff_pct}%)
                </div>
                <input
                  type="number"
                  step="0.01"
                  aria-label={`Preço personalizado para ${sug.menu_item_name}`}
                  className="input"
                  style={{ width: 130, marginTop: 6 }}
                  placeholder={String(sug.suggested_sale_price)}
                  value={customPrices[sug.id] ?? ''}
                  onChange={(e) =>
                    setCustomPrices({ ...customPrices, [sug.id]: e.target.value })
                  }
                />
              </div>
            ),
          },
          {
            key: 'actions',
            header: 'Ação',
            isActions: true,
            cell: (sug) => (
              <div className="flex-gap">
                <button
                  type="button"
                  className="btn btn-success btn-sm"
                  onClick={() => handleApply(sug)}
                >
                  Aplicar preço
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => handleDismiss(sug)}
                >
                  Ignorar
                </button>
              </div>
            ),
          },
        ]}
      />
    </div>
  );
}
