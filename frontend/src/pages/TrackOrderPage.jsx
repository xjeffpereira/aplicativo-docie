import React, { useEffect, useRef, useState } from 'react';
import { api } from '../api/client.js';
import { CheckIcon, MapPinIcon, RefreshIcon } from '../components/Icons.jsx';
import { PixPaymentCard } from '../components/PixPaymentCard.jsx';
import { LoadingState, ResponsiveDataView, StatusBanner } from '../components/ui';
import {
  FULFILLMENT_TYPE_META,
  ORDER_STATUS_META,
  PAYMENT_STATUS_META,
  formatBRL,
  formatDateTime,
} from '../utils/format.js';

const DELIVERY_STEPS = [
  { key: 'PENDENTE', label: 'Pendente' },
  { key: 'CONFIRMADO', label: 'Confirmado' },
  { key: 'EM_PREPARO', label: 'Em preparo' },
  { key: 'SAIU_ENTREGA', label: 'Saiu para entrega' },
  { key: 'ENTREGUE', label: 'Entregue' },
];

const PICKUP_STEPS = [
  { key: 'PENDENTE', label: 'Pendente' },
  { key: 'CONFIRMADO', label: 'Confirmado' },
  { key: 'EM_PREPARO', label: 'Em preparo' },
  { key: 'ENTREGUE', label: 'Retirado' },
];

function generateTrackIdemKey() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `docie-pay-${crypto.randomUUID()}`;
  }
  return `docie-pay-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function TrackOrderPage({ initialOrderCode = '', checkoutReturn = '', showToast }) {
  const [code, setCode] = useState(initialOrderCode);
  const [order, setOrder] = useState(null);
  const [paymentConfig, setPaymentConfig] = useState(null);
  const [startingCheckout, setStartingCheckout] = useState(false);
  const checkoutIdemRef = useRef({ orderCode: '', key: '' });
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    api
      .getPublicPaymentConfig()
      .then((res) => setPaymentConfig(res.paymentConfig || null))
      .catch(() => {});
  }, []);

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

  async function handleStartGatewayCheckout() {
    if (!order?.order_code || startingCheckout) return;
    try {
      setStartingCheckout(true);
      if (checkoutIdemRef.current.orderCode !== order.order_code || !checkoutIdemRef.current.key) {
        checkoutIdemRef.current = { orderCode: order.order_code, key: generateTrackIdemKey() };
      }
      const res = await api.createPublicPaymentSession(
        order.order_code,
        {},
        { idempotencyKey: checkoutIdemRef.current.key }
      );
      if (res?.payment?.checkoutUrl) {
        window.location.assign(res.payment.checkoutUrl);
      } else {
        showToast('Sessão de pagamento criada, mas sem URL de redirecionamento.', 'warning');
      }
    } catch (err) {
      checkoutIdemRef.current = { orderCode: order.order_code, key: generateTrackIdemKey() };
      showToast(err.message, 'error');
    } finally {
      setStartingCheckout(false);
    }
  }

  const statusMeta = order
    ? ORDER_STATUS_META[order.status] || { label: order.status, color: 'badge-neutral' }
    : null;
  const paymentMeta = order
    ? PAYMENT_STATUS_META[order.payment_status] || PAYMENT_STATUS_META.AGUARDANDO_PAGAMENTO
    : null;
  const fulfillmentMeta = order
    ? FULFILLMENT_TYPE_META[order.fulfillment_type || 'DELIVERY'] || FULFILLMENT_TYPE_META.DELIVERY
    : null;
  const steps = order?.fulfillment_type === 'PICKUP' ? PICKUP_STEPS : DELIVERY_STEPS;
  const currentStepIndex = order
    ? steps.findIndex((step) => step.key === order.status)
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

        {checkoutReturn && (
          <StatusBanner
            tone={checkoutReturn === 'failure' ? 'error' : 'info'}
            className="track-status-banner"
          >
            {checkoutReturn === 'success'
              ? 'Retorno do checkout registrado. A confirmação final do pagamento depende exclusivamente da validação automática pelo servidor (webhook).'
              : checkoutReturn === 'pending'
              ? 'Pagamento em processamento no Mercado Pago. Atualize em instantes para acompanhar a confirmação.'
              : 'O checkout no Mercado Pago não foi concluído ou foi cancelado. Você pode tentar novamente abaixo.'}
          </StatusBanner>
        )}

        {error && (
          <StatusBanner tone="error" className="track-status-banner">
            {error}
          </StatusBanner>
        )}

        {loading && !order && (
          <div style={{ marginTop: 18 }}>
            <LoadingState
              title="Consultando pedido..."
              description="Buscando os dados e o andamento atual do seu pedido."
              rows={2}
            />
          </div>
        )}

        {order && (
          <div style={{ marginTop: 24, borderTop: '1px solid var(--border)', paddingTop: 20 }}>
            <div className="flex-between" style={{ gap: 12, flexWrap: 'wrap' }}>
              <div>
                <h2 style={{ fontSize: '1.55rem' }}>Pedido {order.order_code}</h2>
                <div className="muted">Realizado em {formatDateTime(order.created_at)}</div>
              </div>
              <div className="flex-gap" style={{ flexWrap: 'wrap' }}>
                {fulfillmentMeta && (
                  <span className={`badge ${fulfillmentMeta.color}`}>
                    {fulfillmentMeta.label}
                  </span>
                )}
                {paymentMeta && (
                  <span className={`badge ${paymentMeta.color}`}>
                    {paymentMeta.label}
                  </span>
                )}
                <span className={`badge ${statusMeta.color}`} style={{ fontSize: '0.84rem', padding: '6px 14px' }}>
                  {statusMeta.label}
                </span>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={loading}
                  onClick={() => lookup(order.order_code)}
                >
                  <RefreshIcon size={14} />
                  Atualizar status
                </button>
              </div>
            </div>

            {order.status === 'CANCELADO' && (
              <StatusBanner tone="error" style={{ marginTop: 14 }}>
                Este pedido foi cancelado. Entre em contato com o estabelecimento em caso de dúvidas.
              </StatusBanner>
            )}

            {order.status !== 'CANCELADO' && currentStepIndex >= 0 && (
              <div className="order-stepper" aria-label="Progresso do pedido">
                {steps.map((step, index) => {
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
                <strong style={{ color: 'var(--ink)' }}>
                  {order.delivery_summary || `Entrega em ${order.neighborhood_snapshot}`}
                </strong>
                {order.fulfillment_type !== 'PICKUP' && order.estimated_minutes
                  ? ` · Previsão: ~${order.estimated_minutes} min`
                  : ''}
              </span>
            </div>

            <div style={{ marginTop: 16 }}>
              <ResponsiveDataView
                items={order.items || []}
                keyExtractor={(item) => item.id}
                emptyTitle="Nenhum item encontrado neste pedido"
                columns={[
                  {
                    key: 'item',
                    header: 'Item',
                    isTitle: true,
                    cell: (item) => (
                      <div>
                        <strong>{item.item_name_snapshot}</strong>
                        {Array.isArray(item.options_snapshot_json) &&
                          item.options_snapshot_json.length > 0 && (
                            <div className="muted" style={{ fontSize: '0.82rem', marginTop: 3 }}>
                              {item.options_snapshot_json
                                .map(
                                  (opt) =>
                                    `${opt.groupName}: ${opt.optionName}${
                                      Number(opt.priceDelta) > 0
                                        ? ` (+${formatBRL(opt.priceDelta)})`
                                        : ''
                                    }`
                                )
                                .join(' · ')}
                            </div>
                          )}
                      </div>
                    ),
                  },
                  {
                    key: 'quantity',
                    header: 'Quantidade',
                    cell: (item) => <span className="tabular">{item.quantity}×</span>,
                  },
                  {
                    key: 'unit',
                    header: 'Unitário',
                    cell: (item) => (
                      <span className="tabular">{formatBRL(item.unit_price_snapshot)}</span>
                    ),
                  },
                  {
                    key: 'total',
                    header: 'Total',
                    align: 'right',
                    cell: (item) => <strong className="tabular">{formatBRL(item.line_total)}</strong>,
                  },
                ]}
              />
            </div>

            <div className="summary-rows">
              <div className="summary-row">
                <span>Subtotal</span>
                <span>{formatBRL(order.subtotal)}</span>
              </div>
              <div className="summary-row">
                <span>
                  {order.fulfillment_type === 'PICKUP'
                    ? 'Retirada no balcão'
                    : `Entrega (${order.neighborhood_snapshot})`}
                </span>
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

            {Array.isArray(order.statusHistory) && order.statusHistory.length > 0 && (
              <div style={{ marginTop: 20, borderTop: '1px solid var(--border)', paddingTop: 16 }}>
                <h3 style={{ fontSize: '1.05rem', marginBottom: 10 }}>Histórico de status</h3>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {order.statusHistory.map((entry) => {
                    const toLabel = ORDER_STATUS_META[entry.to_status]?.label || entry.to_status;
                    const fromLabel = entry.from_status
                      ? ORDER_STATUS_META[entry.from_status]?.label || entry.from_status
                      : null;
                    return (
                      <div
                        key={entry.id}
                        className="flex-between"
                        style={{
                          fontSize: '0.86rem',
                          padding: '6px 10px',
                          borderRadius: 8,
                          background: 'var(--surface-muted, rgba(0,0,0,0.03))',
                        }}
                      >
                        <span>
                          {fromLabel ? `${fromLabel} → ` : ''}
                          <strong>{toLabel}</strong>
                        </span>
                        <span className="muted tabular">{formatDateTime(entry.created_at)}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {order.pix && order.status === 'PENDENTE' && (
              <PixPaymentCard
                pix={order.pix}
                title={`Pagamento PIX do pedido ${order.order_code}`}
                showToast={showToast}
              />
            )}

            {paymentConfig?.enabled &&
              order.status === 'PENDENTE' &&
              ['PIX', 'CARTAO'].includes(order.payment_method) &&
              ['AGUARDANDO_PAGAMENTO', 'RECUSADO', 'EXPIRADO'].includes(order.payment_status) && (
                <div
                  className="card"
                  style={{
                    marginTop: 18,
                    background: 'var(--surface-muted, rgba(0,0,0,0.03))',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 12,
                    flexWrap: 'wrap',
                  }}
                >
                  <div>
                    <strong>Pagamento online via Mercado Pago</strong>
                    <div className="muted" style={{ fontSize: '0.84rem', marginTop: 2 }}>
                      {order.latestPayment?.status === 'RECUSADO'
                        ? 'O pagamento anterior foi recusado. Você pode tentar novamente pelo Checkout Pro.'
                        : 'Conclua seu pagamento com PIX ou Cartão no ambiente seguro do Mercado Pago.'}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={startingCheckout}
                    onClick={handleStartGatewayCheckout}
                  >
                    {startingCheckout
                      ? 'Abrindo Checkout Pro...'
                      : order.latestPayment?.checkoutUrl
                      ? 'Continuar no Mercado Pago'
                      : 'Pagar com Mercado Pago'}
                  </button>
                </div>
              )}
          </div>
        )}
      </div>
    </div>
  );
}
