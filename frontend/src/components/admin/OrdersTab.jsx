import React, { useMemo, useState } from 'react';
import { api } from '../../api/client.js';
import {
  FULFILLMENT_TYPE_META,
  ORDER_STATUS_META,
  PAYMENT_STATUS_META,
  formatBRL,
  formatDateTime,
} from '../../utils/format.js';
import { AlertTriangleIcon, CheckIcon, MapPinIcon, ReceiptIcon, RefreshIcon } from '../Icons.jsx';
import { ConfirmDialog, EmptyState } from '../ui';

const CHANNEL_META = {
  DOCIE: { label: 'Loja Dociê', badgeClass: 'badge-neutral' },
  IFOOD: { label: 'iFood', badgeClass: 'badge-red' },
  QUERO_DELIVERY: { label: 'Quero Delivery', badgeClass: 'badge-purple' },
};

const STATUS_OPTIONS = Object.keys(ORDER_STATUS_META);

function getFallbackNextStatuses(status, fulfillmentType = 'DELIVERY') {
  if (status === 'PENDENTE') return ['CONFIRMADO', 'CANCELADO'];
  if (status === 'CONFIRMADO') return ['EM_PREPARO', 'CANCELADO'];
  if (status === 'EM_PREPARO') {
    return fulfillmentType === 'PICKUP'
      ? ['ENTREGUE', 'CANCELADO']
      : ['SAIU_ENTREGA', 'CANCELADO'];
  }
  if (status === 'SAIU_ENTREGA') return ['ENTREGUE', 'CANCELADO'];
  return [];
}

function getNextStepAction(order) {
  if (order.status === 'PENDENTE') {
    return { next: 'CONFIRMADO', label: 'Aceitar pedido', btnClass: 'btn-success' };
  }
  if (order.status === 'CONFIRMADO') {
    return { next: 'EM_PREPARO', label: 'Iniciar preparo', btnClass: 'btn-primary' };
  }
  if (order.status === 'EM_PREPARO') {
    return order.fulfillment_type === 'PICKUP'
      ? { next: 'ENTREGUE', label: 'Marcar retirado', btnClass: 'btn-success' }
      : { next: 'SAIU_ENTREGA', label: 'Despachar entrega', btnClass: 'btn-primary' };
  }
  if (order.status === 'SAIU_ENTREGA') {
    return { next: 'ENTREGUE', label: 'Marcar entregue', btnClass: 'btn-success' };
  }
  return null;
}

export function OrdersTab({ orders, onReload, onOpenOperations, showToast }) {
  const [filterStatus, setFilterStatus] = useState('TODOS');
  const [filterChannel, setFilterChannel] = useState('TODOS');
  const [updatingId, setUpdatingId] = useState(null);
  const [cancelTarget, setCancelTarget] = useState(null);
  const [cancelReason, setCancelReason] = useState('');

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

  async function handleStatusChange(orderId, newStatus, reason) {
    try {
      setUpdatingId(orderId);
      if (newStatus === 'CANCELADO') {
        await api.cancelOrder(orderId, reason);
      } else {
        await api.updateOrderStatus(orderId, newStatus, reason);
      }
      showToast(
        `Pedido atualizado para "${ORDER_STATUS_META[newStatus]?.label || newStatus}".`,
        'success'
      );
      await onReload();
      return true;
    } catch (err) {
      showToast(err.message, 'error');
      return false;
    } finally {
      setUpdatingId(null);
    }
  }

  function requestStatusChange(order, newStatus) {
    if (newStatus === order.status) return;
    if (newStatus === 'CANCELADO') {
      setCancelReason('');
      setCancelTarget(order);
      return;
    }
    handleStatusChange(order.id, newStatus);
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
          <div className="flex-gap">
            {onOpenOperations && (
              <button type="button" className="btn btn-primary btn-sm" onClick={onOpenOperations}>
                Abrir fila operacional
              </button>
            )}
            <button type="button" className="btn btn-secondary btn-sm" onClick={onReload}>
              <RefreshIcon size={14} />
              Atualizar fila
            </button>
          </div>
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
        <EmptyState
          icon={<ReceiptIcon size={22} />}
          title="Nenhum pedido nesta etapa"
          description="Quando um cliente finalizar um pedido na loja, ele aparecerá aqui imediatamente."
        />
      ) : (
        <div className="order-cards-grid">
          {visibleOrders.map((order) => {
            const meta = ORDER_STATUS_META[order.status] || {
              label: order.status,
              color: 'badge-neutral',
            };
            const fulfillment = order.fulfillment_type || 'DELIVERY';
            const fulfillmentMeta =
              FULFILLMENT_TYPE_META[fulfillment] || FULFILLMENT_TYPE_META.DELIVERY;
            const paymentMeta =
              PAYMENT_STATUS_META[order.payment_status || 'AGUARDANDO_PAGAMENTO'] ||
              PAYMENT_STATUS_META.AGUARDANDO_PAGAMENTO;
            const nextAction = getNextStepAction(order);
            const allowedNext = Array.isArray(order.allowedNextStatuses)
              ? order.allowedNextStatuses
              : getFallbackNextStatuses(order.status, fulfillment);
            const selectOptions = [order.status, ...allowedNext.filter((st) => st !== order.status)];

            return (
              <article key={order.id} className={`order-card status-${order.status}`}>
                <div className="flex-between">
                  <div>
                    <div className="flex-gap" style={{ flexWrap: 'wrap' }}>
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
                      <span className={`badge ${fulfillmentMeta.color}`}>
                        {fulfillmentMeta.label}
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
                      {fulfillment === 'PICKUP' ? (
                        <strong style={{ color: 'var(--ink)' }}>Retirada no balcão</strong>
                      ) : (
                        <>
                          {order.address_street}, {order.address_number}
                          {order.address_complement ? ` (${order.address_complement})` : ''} —{' '}
                          <strong style={{ color: 'var(--ink)' }}>{order.neighborhood_snapshot}</strong>
                        </>
                      )}
                    </span>
                  </div>
                  {order.notes && (
                    <div className="order-note-box">
                      Observação: {order.notes}
                    </div>
                  )}
                  {order.status === 'CANCELADO' && order.cancellation_reason && (
                    <div className="order-note-box" style={{ color: 'var(--red)' }}>
                      Motivo do cancelamento: {order.cancellation_reason}
                    </div>
                  )}
                </div>

                <div className="order-items-box">
                  {(order.items || []).map((it) => (
                    <div key={it.id} style={{ paddingBottom: 4 }}>
                      <div className="flex-between tabular">
                        <span>
                          <strong>{it.quantity}×</strong> {it.item_name_snapshot}
                        </span>
                        <span className="muted">{formatBRL(it.line_total)}</span>
                      </div>
                      {Array.isArray(it.options_snapshot_json) &&
                        it.options_snapshot_json.length > 0 && (
                          <div className="muted" style={{ fontSize: '0.78rem', paddingLeft: 16 }}>
                            {it.options_snapshot_json
                              .map((opt) => `${opt.groupName}: ${opt.optionName}`)
                              .join(' · ')}
                          </div>
                        )}
                      {it.notes && (
                        <div className="muted" style={{ fontSize: '0.78rem', paddingLeft: 16 }}>
                          Obs.: {it.notes}
                        </div>
                      )}
                    </div>
                  ))}
                </div>

                <div
                  className="tabular"
                  style={{ fontSize: '0.86rem', display: 'flex', flexDirection: 'column', gap: 4 }}
                >
                  <div className="flex-between muted">
                    <span>
                      {fulfillment === 'PICKUP'
                        ? 'Subtotal (retirada no balcão)'
                        : `Subtotal + frete (${order.neighborhood_snapshot})`}
                    </span>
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
                    <span className="flex-gap" style={{ flexWrap: 'wrap' }}>
                      Total <span className={`badge ${paymentMeta.color}`}>{paymentMeta.label}</span>
                      <span className="badge badge-neutral">{order.payment_method}</span>
                    </span>
                    <strong style={{ color: 'var(--ink)' }}>{formatBRL(order.total)}</strong>
                  </div>
                </div>

                {Array.isArray(order.statusHistory) && order.statusHistory.length > 0 && (
                  <details style={{ fontSize: '0.8rem' }}>
                    <summary style={{ cursor: 'pointer', color: 'var(--ink-muted)' }}>
                      Histórico de status ({order.statusHistory.length})
                    </summary>
                    <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 4 }}>
                      {order.statusHistory.map((h) => (
                        <div key={h.id} className="flex-between muted">
                          <span>
                            {h.from_status ? `${h.from_status} → ` : ''}
                            <strong>{h.to_status}</strong> ({h.actor_name || 'Sistema'})
                          </span>
                          <span className="tabular">{formatDateTime(h.created_at)}</span>
                        </div>
                      ))}
                    </div>
                  </details>
                )}

                <div className="flex-gap" style={{ marginTop: 'auto', paddingTop: 6 }}>
                  {nextAction && (
                    <button
                      type="button"
                      className={`btn ${nextAction.btnClass}`}
                      style={{ flex: 1 }}
                      disabled={updatingId === order.id}
                      onClick={() => requestStatusChange(order, nextAction.next)}
                    >
                      <CheckIcon size={15} />
                      {updatingId === order.id ? 'Atualizando...' : nextAction.label}
                    </button>
                  )}

                  {allowedNext.includes('CANCELADO') && order.status === 'PENDENTE' && (
                    <button
                      type="button"
                      className="btn btn-danger"
                      disabled={updatingId === order.id}
                      onClick={() => {
                        setCancelReason('');
                        setCancelTarget(order);
                      }}
                    >
                      Recusar
                    </button>
                  )}

                  <select
                    aria-label={`Alterar status do pedido ${order.order_code}`}
                    className={`input order-status-select ${nextAction ? '' : 'full'}`}
                    disabled={updatingId === order.id || allowedNext.length === 0}
                    value={order.status}
                    onChange={(e) => requestStatusChange(order, e.target.value)}
                  >
                    {selectOptions.map((st) => (
                      <option key={st} value={st}>
                        {ORDER_STATUS_META[st]?.label || st}
                      </option>
                    ))}
                  </select>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(cancelTarget)}
        title={`Cancelar pedido ${cancelTarget?.order_code || ''}?`}
        description={
          <div>
            <p style={{ margin: '0 0 10px' }}>
              Esta ação altera o status para Cancelado e devolve automaticamente os insumos, produtos preparados e cupom utilizado ao estoque.
            </p>
            <textarea
              className="input"
              rows={2}
              maxLength={400}
              placeholder="Motivo do cancelamento (opcional)"
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
            />
          </div>
        }
        confirmLabel="Confirmar cancelamento"
        cancelLabel="Voltar"
        tone="danger"
        loading={Boolean(cancelTarget && updatingId === cancelTarget.id)}
        onCancel={() => {
          setCancelTarget(null);
          setCancelReason('');
        }}
        onConfirm={async () => {
          if (!cancelTarget) return;
          const ok = await handleStatusChange(cancelTarget.id, 'CANCELADO', cancelReason);
          if (ok) {
            setCancelTarget(null);
            setCancelReason('');
          }
        }}
      />
    </div>
  );
}
