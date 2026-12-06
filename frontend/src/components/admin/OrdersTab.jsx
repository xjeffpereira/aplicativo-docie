import React, { useMemo, useState } from 'react';
import { api } from '../../api/client.js';
import { formatBRL, formatDateTime, ORDER_STATUS_META } from '../../utils/format.js';
import { AlertTriangleIcon, CheckIcon, MapPinIcon, ReceiptIcon, RefreshIcon } from '../Icons.jsx';

const CHANNEL_META = {
  DOCIE: { label: 'Loja Dociê', badgeClass: 'badge-neutral' },
  IFOOD: { label: 'iFood', badgeClass: 'badge-red' },
  QUERO_DELIVERY: { label: 'Quero Delivery', badgeClass: 'badge-purple' },
};

const STATUS_OPTIONS = Object.keys(ORDER_STATUS_META);

const NEXT_STEP = {
  PENDENTE: { next: 'CONFIRMADO', label: 'Aceitar pedido', btnClass: 'btn-success' },
  CONFIRMADO: { next: 'EM_PREPARO', label: 'Iniciar preparo', btnClass: 'btn-primary' },
  EM_PREPARO: { next: 'SAIU_ENTREGA', label: 'Despachar entrega', btnClass: 'btn-primary' },
  SAIU_ENTREGA: { next: 'ENTREGUE', label: 'Marcar entregue', btnClass: 'btn-success' },
};

export function OrdersTab({ orders, onReload, showToast }) {
  const [filterStatus, setFilterStatus] = useState('TODOS');
  const [filterChannel, setFilterChannel] = useState('TODOS');
  const [updatingId, setUpdatingId] = useState(null);

  const counts = useMemo(() => {
    const map = { TODOS: orders.length };
    for (const st of STATUS_OPTIONS) map[st] = 0;
    for (const o of orders) map[o.status] = (map[o.status] || 0) + 1;
    return map;
  }, [orders]);

  const visibleOrders = orders.filter((o) => {
    if (filterStatus !== 'TODOS' && o.status !== filterStatus) return false;
    const ch = o.source_channel || 'DOCIE';
    if (filterChannel !== 'TODOS' && ch !== filterChannel) return false;
    return true;
  });

  async function handleStatusChange(orderId, newStatus) {
    try {
      setUpdatingId(orderId);
      await api.updateOrderStatus(orderId, newStatus);
      showToast(
        `Pedido atualizado para "${ORDER_STATUS_META[newStatus]?.label || newStatus}".`,
        'success'
      );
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
            <h2 style={{ fontSize: '1.6rem' }}>Gestor de pedidos</h2>
            <p className="muted" style={{ margin: '4px 0 0' }}>
              Aceite e acompanhe cada etapa com um clique. Cancelamentos estornam os insumos ao estoque automaticamente.
            </p>
          </div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={onReload}>
            <RefreshIcon size={14} />
            Atualizar fila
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

        <div className="category-chips" style={{ marginTop: 10 }}>
          {[
            { id: 'TODOS', label: 'Todos os canais' },
            { id: 'DOCIE', label: 'Loja Dociê' },
            { id: 'IFOOD', label: 'iFood' },
            { id: 'QUERO_DELIVERY', label: 'Quero Delivery' },
          ].map((ch) => (
            <button
              key={ch.id}
              type="button"
              className={`chip ${filterChannel === ch.id ? 'active' : ''}`}
              onClick={() => setFilterChannel(ch.id)}
            >
              {ch.label}
            </button>
          ))}
        </div>
      </div>

      {visibleOrders.length === 0 ? (
        <div className="card" style={{ textAlign: 'center', padding: 36 }}>
          <div className="cart-empty-icon">
            <ReceiptIcon size={20} />
          </div>
          <strong>Nenhum pedido nesta etapa</strong>
          <p className="muted" style={{ margin: '6px auto 0' }}>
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
                    <div className="flex-gap">
                      <strong className="tabular" style={{ fontSize: '1.02rem' }}>
                        {order.order_code}
                      </strong>
                      <span
                        className={`badge ${
                          (CHANNEL_META[order.source_channel || 'DOCIE'] || CHANNEL_META.DOCIE)
                            .badgeClass
                        }`}
                      >
                        {(CHANNEL_META[order.source_channel || 'DOCIE'] || CHANNEL_META.DOCIE).label}
                      </span>
                      {order.external_display_id && (
                        <span className="muted tabular">{order.external_display_id}</span>
                      )}
                    </div>
                    <div className="muted">{formatDateTime(order.created_at)}</div>
                  </div>
                  <span className={`badge ${meta.color}`}>{meta.label}</span>
                </div>

                {order.stock_conflict && (
                  <div className="stock-conflict-box">
                    <AlertTriangleIcon size={15} />
                    <span>
                      Conflito de estoque: pedido externo acima do saldo compartilhado. Confirme produção ou cancele.
                    </span>
                  </div>
                )}

                <div>
                  <div className="flex-gap" style={{ fontWeight: 600 }}>
                    <span>{order.customer_name}</span>
                    <span className="muted tabular" style={{ fontWeight: 400 }}>
                      {order.customer_phone}
                    </span>
                  </div>
                  <div className="muted flex-gap" style={{ marginTop: 4, alignItems: 'flex-start' }}>
                    <MapPinIcon size={14} />
                    <span>
                      {order.address_street}, {order.address_number}
                      {order.address_complement ? ` (${order.address_complement})` : ''} —{' '}
                      <strong style={{ color: 'var(--ink)' }}>{order.neighborhood_snapshot}</strong>
                    </span>
                  </div>
                  {order.notes && (
                    <div className="order-note-box">
                      Observação: {order.notes}
                    </div>
                  )}
                </div>

                <div className="order-items-box">
                  {(order.items || []).map((it) => (
                    <div key={it.id} className="flex-between tabular">
                      <span>
                        <strong>{it.quantity}×</strong> {it.item_name_snapshot}
                      </span>
                      <span className="muted">{formatBRL(it.line_total)}</span>
                    </div>
                  ))}
                </div>

                <div
                  className="tabular"
                  style={{ fontSize: '0.86rem', display: 'flex', flexDirection: 'column', gap: 4 }}
                >
                  <div className="flex-between muted">
                    <span>Subtotal + frete ({order.neighborhood_snapshot})</span>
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
                  <div className="flex-between" style={{ marginTop: 4, fontSize: '0.98rem' }}>
                    <span className="flex-gap">
                      Total <span className="badge badge-neutral">{order.payment_method}</span>
                    </span>
                    <strong style={{ color: 'var(--ink)' }}>{formatBRL(order.total)}</strong>
                  </div>
                </div>

                <div className="flex-gap" style={{ marginTop: 'auto', paddingTop: 6 }}>
                  {nextAction && (
                    <button
                      type="button"
                      className={`btn ${nextAction.btnClass}`}
                      style={{ flex: 1 }}
                      disabled={updatingId === order.id}
                      onClick={() => handleStatusChange(order.id, nextAction.next)}
                    >
                      <CheckIcon size={15} />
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
                    className={`input order-status-select ${nextAction ? '' : 'full'}`}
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
