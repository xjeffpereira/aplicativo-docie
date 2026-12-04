import React, { useMemo, useState } from 'react';
import { api } from '../../api/client.js';
import { formatBRL, formatDateTime, ORDER_STATUS_META } from '../../utils/format.js';

const STATUS_OPTIONS = Object.keys(ORDER_STATUS_META);

const NEXT_STEP = {
  PENDENTE: { next: 'CONFIRMADO', label: '✓ Aceitar Pedido', btnClass: 'btn-success' },
  CONFIRMADO: { next: 'EM_PREPARO', label: '🍳 Iniciar Preparo', btnClass: 'btn-primary' },
  EM_PREPARO: { next: 'SAIU_ENTREGA', label: '🛵 Despachar Entrega', btnClass: 'btn-primary' },
  SAIU_ENTREGA: { next: 'ENTREGUE', label: '✅ Marcar Entregue', btnClass: 'btn-success' },
};

export function OrdersTab({ orders, onReload, showToast }) {
  const [filterStatus, setFilterStatus] = useState('TODOS');
  const [updatingId, setUpdatingId] = useState(null);

  const counts = useMemo(() => {
    const map = { TODOS: orders.length };
    for (const st of STATUS_OPTIONS) map[st] = 0;
    for (const o of orders) map[o.status] = (map[o.status] || 0) + 1;
    return map;
  }, [orders]);

  const visibleOrders =
    filterStatus === 'TODOS' ? orders : orders.filter((o) => o.status === filterStatus);

  async function handleStatusChange(orderId, newStatus) {
    try {
      setUpdatingId(orderId);
      await api.updateOrderStatus(orderId, newStatus);
      showToast(`Pedido atualizado para "${ORDER_STATUS_META[newStatus]?.label || newStatus}".`, 'success');
      await onReload();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setUpdatingId(null);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="card">
        <div className="flex-between" style={{ marginBottom: 14 }}>
          <div>
            <h2>Gestor de Pedidos</h2>
            <p className="muted">
              Aceite e acompanhe cada etapa com 1 clique. Cancelamentos estornam automaticamente os insumos ao estoque.
            </p>
          </div>
          <button className="btn btn-secondary btn-sm" onClick={onReload}>
            ↻ Atualizar Fila
          </button>
        </div>

        <div className="category-chips">
          <button
            type="button"
            className={`chip ${filterStatus === 'TODOS' ? 'active' : ''}`}
            onClick={() => setFilterStatus('TODOS')}
          >
            Todos ({counts.TODOS})
          </button>
          {STATUS_OPTIONS.map((st) => (
            <button
              key={st}
              type="button"
              className={`chip ${filterStatus === st ? 'active' : ''}`}
              onClick={() => setFilterStatus(st)}
            >
              {ORDER_STATUS_META[st].label} ({counts[st]})
            </button>
          ))}
        </div>
      </div>

      {visibleOrders.length === 0 ? (
        <div className="card" style={{ textAlign: 'center', padding: 36 }}>
          <div style={{ fontSize: '2rem', marginBottom: 8 }}>🧾</div>
          <strong>Nenhum pedido nesta etapa</strong>
          <p className="muted" style={{ marginTop: 4 }}>
            Quando um cliente finalizar um pedido na loja, ele aparecerá aqui imediatamente.
          </p>
        </div>
      ) : (
        <div className="order-cards-grid">
          {visibleOrders.map((order) => {
            const meta = ORDER_STATUS_META[order.status] || {
              label: order.status,
              color: 'badge-neutral',
            };
            const nextAction = NEXT_STEP[order.status];

            return (
              <article key={order.id} className={`order-card status-${order.status}`}>
                <div className="flex-between">
                  <div>
                    <strong style={{ fontSize: '1.04rem' }}>{order.order_code}</strong>
                    <div className="muted">{formatDateTime(order.created_at)}</div>
                  </div>
                  <span className={`badge ${meta.color}`}>{meta.label}</span>
                </div>

                <div>
                  <div style={{ fontWeight: 700 }}>
                    {order.customer_name} • <span className="muted">{order.customer_phone}</span>
                  </div>
                  <div className="muted" style={{ marginTop: 2 }}>
                    📍 {order.address_street}, {order.address_number}{' '}
                    {order.address_complement ? `(${order.address_complement})` : ''} —{' '}
                    <strong>{order.neighborhood_snapshot}</strong>
                  </div>
                  {order.notes && (
                    <div
                      style={{
                        marginTop: 6,
                        background: 'var(--gold-soft)',
                        color: '#92400e',
                        padding: '6px 10px',
                        borderRadius: 8,
                        fontSize: '0.82rem',
                      }}
                    >
                      📝 Obs: {order.notes}
                    </div>
                  )}
                </div>

                <div className="order-items-box">
                  {(order.items || []).map((it) => (
                    <div key={it.id} className="flex-between">
                      <span>
                        <strong>{it.quantity}×</strong> {it.item_name_snapshot}
                      </span>
                      <span className="muted">{formatBRL(it.line_total)}</span>
                    </div>
                  ))}
                </div>

                <div style={{ fontSize: '0.86rem', display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <div className="flex-between muted">
                    <span>Subtotal + Frete ({order.neighborhood_snapshot})</span>
                    <span>
                      {formatBRL(order.subtotal)} + {formatBRL(order.delivery_fee)}
                    </span>
                  </div>
                  {Number(order.discount_amount) > 0 && (
                    <div className="flex-between" style={{ color: 'var(--green)', fontWeight: 600 }}>
                      <span>Cupom {order.coupon_code_snapshot}</span>
                      <span>− {formatBRL(order.discount_amount)}</span>
                    </div>
                  )}
                  <div className="flex-between" style={{ marginTop: 4, fontSize: '1rem' }}>
                    <span>
                      Total <span className="badge badge-neutral">{order.payment_method}</span>
                    </span>
                    <strong style={{ color: 'var(--ink)' }}>{formatBRL(order.total)}</strong>
                  </div>
                </div>

                {/* Ações rápidas estilo Gestor de Pedidos iFood */}
                <div className="flex-gap" style={{ marginTop: 'auto', paddingTop: 6 }}>
                  {nextAction && (
                    <button
                      type="button"
                      className={`btn ${nextAction.btnClass}`}
                      style={{ flex: 1 }}
                      disabled={updatingId === order.id}
                      onClick={() => handleStatusChange(order.id, nextAction.next)}
                    >
                      {updatingId === order.id ? 'Atualizando...' : nextAction.label}
                    </button>
                  )}

                  {order.status === 'PENDENTE' && (
                    <button
                      type="button"
                      className="btn btn-danger"
                      disabled={updatingId === order.id}
                      onClick={() => handleStatusChange(order.id, 'CANCELADO')}
                    >
                      Recusar
                    </button>
                  )}

                  <select
                    aria-label={`Alterar status do pedido ${order.order_code}`}
                    className="input"
                    style={{ width: nextAction ? 140 : '100%' }}
                    disabled={updatingId === order.id}
                    value={order.status}
                    onChange={(e) => handleStatusChange(order.id, e.target.value)}
                  >
                    {STATUS_OPTIONS.map((st) => (
                      <option key={st} value={st}>
                        {ORDER_STATUS_META[st].label}
                      </option>
                    ))}
                  </select>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
