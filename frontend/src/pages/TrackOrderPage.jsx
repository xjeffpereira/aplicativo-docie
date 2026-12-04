import React, { useEffect, useState } from 'react';
import { api } from '../api/client.js';
import { PixPaymentCard } from '../components/PixPaymentCard.jsx';
import { formatBRL, formatDateTime, ORDER_STATUS_META } from '../utils/format.js';

export function TrackOrderPage({ initialOrderCode = '' }) {
  const [code, setCode] = useState(initialOrderCode);
  const [order, setOrder] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function lookup(targetCode) {
    const clean = (targetCode || '').trim();
    if (!clean) return;
    try {
      setLoading(true);
      setError('');
      const res = await api.trackOrder(clean);
      setOrder(res.order);
    } catch (err) {
      setOrder(null);
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (initialOrderCode) {
      setCode(initialOrderCode);
      lookup(initialOrderCode);
    }
  }, [initialOrderCode]);

  const statusMeta = order ? ORDER_STATUS_META[order.status] || { label: order.status, color: 'badge-neutral' } : null;

  return (
    <div style={{ maxWidth: 720, margin: '0 auto' }}>
      <div className="card">
        <h2>Acompanhar Pedido</h2>
        <p className="muted" style={{ marginTop: 4 }}>
          Digite o código do pedido recebido após a finalização (ex: DOC-A1B2C3).
        </p>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            lookup(code);
          }}
          className="flex-gap"
          style={{ marginTop: 14 }}
        >
          <input
            className="input"
            style={{ flex: 1, textTransform: 'uppercase' }}
            placeholder="Código do pedido (DOC-...)"
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
          <button className="btn btn-primary" disabled={loading}>
            {loading ? 'Buscando...' : 'Consultar'}
          </button>
        </form>

        {error && (
          <div className="badge badge-red" style={{ marginTop: 14, padding: '8px 14px' }}>
            {error}
          </div>
        )}

        {order && (
          <div style={{ marginTop: 22, borderTop: '1px solid var(--border)', paddingTop: 18 }}>
            <div className="flex-between">
              <div>
                <h3>Pedido {order.order_code}</h3>
                <div className="muted">Criado em {formatDateTime(order.created_at)}</div>
              </div>
              <span className={`badge ${statusMeta.color}`} style={{ fontSize: '0.88rem', padding: '6px 14px' }}>
                {statusMeta.label}
              </span>
            </div>

            <div style={{ marginTop: 14 }}>
              <strong>Entrega:</strong> {order.address_street}, {order.address_number}{' '}
              {order.address_complement ? `(${order.address_complement})` : ''} —{' '}
              <strong>{order.neighborhood_snapshot}</strong>
            </div>

            <div className="table-wrap" style={{ marginTop: 14 }}>
              <table>
                <thead>
                  <tr>
                    <th>Item</th>
                    <th>Qtd</th>
                    <th>Unitário</th>
                    <th>Total</th>
                  </tr>
                </thead>
                <tbody>
                  {order.items.map((item) => (
                    <tr key={item.id}>
                      <td>{item.item_name_snapshot}</td>
                      <td>{item.quantity}</td>
                      <td>{formatBRL(item.unit_price_snapshot)}</td>
                      <td>{formatBRL(item.line_total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="summary-rows">
              <div className="summary-row">
                <span>Subtotal</span>
                <span>{formatBRL(order.subtotal)}</span>
              </div>
              <div className="summary-row">
                <span>Frete ({order.neighborhood_snapshot})</span>
                <span>{formatBRL(order.delivery_fee)}</span>
              </div>
              {Number(order.discount_amount) > 0 && (
                <div className="summary-row" style={{ color: 'var(--green)' }}>
                  <span>Cupom ({order.coupon_code_snapshot})</span>
                  <span>− {formatBRL(order.discount_amount)}</span>
                </div>
              )}
              <div className="summary-row total">
                <span>Total</span>
                <span>{formatBRL(order.total)}</span>
              </div>
            </div>

            {order.pix && order.status === 'PENDENTE' && (
              <PixPaymentCard
                pix={order.pix}
                title={`Pagamento PIX — Pedido ${order.order_code}`}
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
}
