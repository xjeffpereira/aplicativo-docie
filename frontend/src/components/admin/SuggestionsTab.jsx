import React, { useState } from 'react';
import { api } from '../../api/client.js';
import { formatBRL, formatDateTime, SUGGESTION_TYPE_META } from '../../utils/format.js';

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

      {suggestions.length === 0 ? (
        <p className="muted">
          Nenhuma sugestão pendente no momento. Todos os preços do cardápio estão alinhados com suas margens alvo.
        </p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Produto do cardápio</th>
                <th>Tipo e motivo</th>
                <th>Custo anterior e novo</th>
                <th>Preço atual e sugerido</th>
                <th>Ação</th>
              </tr>
            </thead>
            <tbody>
              {suggestions.map((sug) => {
                const meta = SUGGESTION_TYPE_META[sug.suggestion_type] || {
                  label: sug.suggestion_type,
                  color: 'badge-neutral',
                };
                return (
                  <tr key={sug.id}>
                    <td>
                      <strong>{sug.menu_item_name}</strong>
                      <div className="muted">Margem alvo: {sug.target_margin_pct}%</div>
                      <div className="muted">{formatDateTime(sug.created_at)}</div>
                    </td>
                    <td style={{ maxWidth: 320 }}>
                      <span className={`badge ${meta.color}`} style={{ marginBottom: 6 }}>
                        {meta.label}
                      </span>
                      <div style={{ fontSize: '0.88rem' }}>{sug.reason}</div>
                    </td>
                    <td>
                      <div>
                        De {formatBRL(sug.previous_cost)} para{' '}
                        <strong>{formatBRL(sug.new_cost)}</strong>
                      </div>
                    </td>
                    <td>
                      <div>
                        Atual: <strong>{formatBRL(sug.live_sale_price)}</strong>
                      </div>
                      <div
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
                        className="input"
                        style={{ width: 130, marginTop: 6 }}
                        placeholder={String(sug.suggested_sale_price)}
                        value={customPrices[sug.id] ?? ''}
                        onChange={(e) =>
                          setCustomPrices({ ...customPrices, [sug.id]: e.target.value })
                        }
                      />
                    </td>
                    <td>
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
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
