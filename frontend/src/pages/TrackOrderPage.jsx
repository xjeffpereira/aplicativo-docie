import React, { useEffect, useState } from 'react';
import { api } from '../api/client.js';
import { CheckIcon, MapPinIcon } from '../components/Icons.jsx';
import { PixPaymentCard } from '../components/PixPaymentCard.jsx';
import { formatBRL, formatDateTime, ORDER_STATUS_META } from '../utils/format.js';

const ORDER_STEPS = [
  { key: 'PENDENTE', label: 'Pendente' },
  { key: 'CONFIRMADO', label: 'Confirmado' },
  { key: 'EM_PREPARO', label: 'Em preparo' },
  { key: 'SAIU_ENTREGA', label: 'Saiu para entrega' },
  { key: 'ENTREGUE', label: 'Entregue' },
];

export function TrackOrderPage({ initialOrderCode = '', showToast }) {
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

  const statusMeta = order
    ? ORDER_STATUS_META[order.status] || { label: order.status, color: 'badge-neutral' }
    : null;
  const currentStepIndex = order
    ? ORDER_STEPS.findIndex((step) => step.key === order.status)
    : -1;

  return (
    <div className="track-shell vitrine-reveal">
      <div className="card">
        <h1 style={{ fontSize: '2rem' }}>Acompanhar pedido</h1>
        <p className="muted" style={{ marginTop: 6 }}>
          Informe o código recebido ao finalizar seu pedido (exemplo: DOC-A1B2C3).
        </p>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            lookup(code);
          }}
          className="flex-gap track-lookup-form"
          style={{ marginTop: 16 }}
        >
          <input
            aria-label="Código do pedido"
            className="input"
            style={{ flex: 1, textTransform: 'uppercase' }}
            placeholder="Código do pedido (DOC-...)"
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
          <button type="submit" className="btn btn-primary" disabled={loading}>
            {loading ? 'Buscando...' : 'Consultar pedido'}
          </button>
        </form>

        {error && (
          <div className="badge badge-red" style={{ marginTop: 14, padding: '8px 14px' }}>
            {error}
          </div>
        )}

        {order && (
          <div style={{ marginTop: 24, borderTop: '1px solid var(--border)', paddingTop: 20 }}>
            <div className="flex-between">
              <div>
                <h2 style={{ fontSize: '1.55rem' }}>Pedido {order.order_code}</h2>
                <div className="muted">Realizado em {formatDateTime(order.created_at)}</div>
              </div>
              <span className={`badge ${statusMeta.color}`} style={{ fontSize: '0.84rem', padding: '6px 14px' }}>
                {statusMeta.label}
              </span>
            </div>

            {order.status !== 'CANCELADO' && currentStepIndex >= 0 && (
              <div className="order-stepper" aria-label="Progresso do pedido">
                {ORDER_STEPS.map((step, index) => {
                  const isCompleted = index < currentStepIndex;
                  const isCurrent = index === currentStepIndex;
                  return (
                    <div
                      key={step.key}
                      className={`order-step ${isCompleted ? 'completed' : ''} ${
                        isCurrent ? 'current' : ''
                      }`}
                    >
                      <span className="order-step-dot">
                        {isCompleted ? <CheckIcon size={12} /> : index + 1}
                      </span>
                      <span>{step.label}</span>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="flex-gap" style={{ marginTop: 14, color: 'var(--ink-muted)', fontSize: '0.9rem' }}>
              <MapPinIcon size={16} />
              <span>
                <strong style={{ color: 'var(--ink)' }}>Entrega:</strong> {order.address_street},{' '}
                {order.address_number}
                {order.address_complement ? ` (${order.address_complement})` : ''} —{' '}
                <strong style={{ color: 'var(--ink)' }}>{order.neighborhood_snapshot}</strong>
              </span>
            </div>

            <div className="table-wrap" style={{ marginTop: 16 }}>
              <table>
                <thead>
                  <tr>
                    <th>Item</th>
                    <th>Quantidade</th>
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
                <span>Entrega ({order.neighborhood_snapshot})</span>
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
                title={`Pagamento PIX do pedido ${order.order_code}`}
                showToast={showToast}
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
}
