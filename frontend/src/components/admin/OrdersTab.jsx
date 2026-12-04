import React, { useState } from 'react';
import { api } from '../../api/client.js';
import { formatBRL, formatDateTime, ORDER_STATUS_META } from '../../utils/format.js';

const STATUS_OPTIONS = Object.keys(ORDER_STATUS_META);

export function OrdersTab({ orders, onReload, showToast }) {
  const [filterStatus, setFilterStatus] = useState('TODOS');
  const [updatingId, setUpdatingId] = useState(null);

  const visibleOrders =
    filterStatus === 'TODOS' ? orders : orders.filter((o) => o.status === filterStatus);

  async function handleStatusChange(orderId, newStatus) {
    try {
      setUpdatingId(orderId);
      await api.updateOrderStatus(orderId, newStatus);
      showToast('Status do pedido atualizado!', 'success');
      await onReload();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setUpdatingId(null);
    }
  }

  return (
    <div className="card">
      <div className="flex-between" style={{ marginBottom: 16 }}>
        <div>
          <h2>Gestão de Pedidos</h2>
          <p className="muted">
            Acompanhe pedidos em tempo real. Cancelar um pedido estorna automaticamente os insumos ao estoque.
          </p>
        </div>
        <div className="flex-gap">
          <select
            className="input"
            style={{ width: 'auto' }}
            value={filterStatus}
            onChange={(e) => setFilterStatus(e.target.value)}
          >
            <option value="TODOS">Todos os status</option>
            {STATUS_OPTIONS.map((st) => (
              <option key={st} value={st}>
                {ORDER_STATUS_META[st].label}
              </option>
            ))}
          </select>
          <button className="btn btn-secondary" onClick={onReload}>
            Atualizar
          </button>
        </div>
      </div>

      {visibleOrders.length === 0 ? (
        <p className="muted">Nenhum pedido encontrado neste filtro.</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Código</th>
                <th>Cliente & Entrega</th>
                <th>Itens</th>
                <th>Valores</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {visibleOrders.map((order) => {
                const meta = ORDER_STATUS_META[order.status] || {
                  label: order.status,
                  color: 'badge-neutral',
                };
                return (
                  <tr key={order.id}>
                    <td>
                      <strong>{order.order_code}</strong>
                      <div className="muted">{formatDateTime(order.created_at)}</div>
                      <div className="muted">{order.payment_method}</div>
                    </td>
                    <td>
                      <strong>{order.customer_name}</strong> ({order.customer_phone})
                      <div className="muted">
                        {order.address_street}, {order.address_number}{' '}
                        {order.address_complement || ''}
                      </div>
                      <span className="badge badge-neutral" style={{ marginTop: 4 }}>
                        Bairro: {order.neighborhood_snapshot}
                      </span>
                      {order.notes && <div className="muted">Obs: {order.notes}</div>}
                    </td>
                    <td>
                      {(order.items || []).map((it) => (
                        <div key={it.id}>
                          {it.quantity}× {it.item_name_snapshot}{' '}
                          <span className="muted">({formatBRL(it.line_total)})</span>
                        </div>
                      ))}
                    </td>
                    <td>
                      <div>Subtotal: {formatBRL(order.subtotal)}</div>
                      <div>Frete: {formatBRL(order.delivery_fee)}</div>
                      {Number(order.discount_amount) > 0 && (
                        <div style={{ color: 'var(--green)' }}>
                          Cupom {order.coupon_code_snapshot}: −{formatBRL(order.discount_amount)}
                        </div>
                      )}
                      <strong>Total: {formatBRL(order.total)}</strong>
                    </td>
                    <td>
                      <div style={{ marginBottom: 6 }}>
                        <span className={`badge ${meta.color}`}>{meta.label}</span>
                      </div>
                      <select
                        className="input"
                        style={{ minWidth: 160 }}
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
