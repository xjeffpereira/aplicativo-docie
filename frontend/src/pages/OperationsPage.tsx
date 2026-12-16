import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { api, resolveAssetUrl } from '../api/client.js';
import {
  FULFILLMENT_TYPE_META,
  ORDER_STATUS_META,
  PAYMENT_STATUS_META,
  formatBRL,
  formatDateTime,
} from '../utils/format.js';
import { DEFAULT_STORE_PROFILE } from '../utils/storeThemes.js';
import {
  AlertTriangleIcon,
  CheckIcon,
  MapPinIcon,
  ReceiptIcon,
  RefreshIcon,
} from '../components/Icons.jsx';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  FormField,
  LoadingState,
  type BadgeTone,
} from '../components/ui';
import type {
  Order,
  OrderStatus,
  ShowToastFn,
  StoreProfile,
  UserSession,
} from '../types/domain';

interface OperationsPageProps {
  showToast: ShowToastFn;
  isAuthenticated: boolean;
  currentUser: UserSession | null;
  authChecking?: boolean;
  authError?: string;
  onRetryAuth?: () => void;
  onAuthSuccess: (token: string, user: UserSession) => void;
  onSessionExpired: () => void;
  onOpenAdmin?: () => void;
  storeProfile?: StoreProfile;
}

const ACTIVE_STATUSES: OrderStatus[] = [
  'PENDENTE',
  'CONFIRMADO',
  'EM_PREPARO',
  'SAIU_ENTREGA',
];

const STATUS_OPTIONS: OrderStatus[] = [
  'PENDENTE',
  'CONFIRMADO',
  'EM_PREPARO',
  'SAIU_ENTREGA',
  'ENTREGUE',
  'CANCELADO',
];

const STATUS_TONE: Record<string, BadgeTone> = {
  PENDENTE: 'warning',
  CONFIRMADO: 'info',
  EM_PREPARO: 'purple',
  SAIU_ENTREGA: 'info',
  ENTREGUE: 'success',
  CANCELADO: 'danger',
};

const CHANNEL_META: Record<string, { label: string; tone: BadgeTone }> = {
  DOCIE: { label: 'Loja Dociê', tone: 'neutral' },
  IFOOD: { label: 'iFood', tone: 'danger' },
  QUERO_DELIVERY: { label: 'Quero Delivery', tone: 'purple' },
};

function computeFallbackNextStatuses(
  status: OrderStatus,
  fulfillmentType: 'DELIVERY' | 'PICKUP' = 'DELIVERY'
): OrderStatus[] {
  switch (status) {
    case 'PENDENTE':
      return ['CONFIRMADO', 'CANCELADO'];
    case 'CONFIRMADO':
      return ['EM_PREPARO', 'CANCELADO'];
    case 'EM_PREPARO':
      return fulfillmentType === 'PICKUP'
        ? ['ENTREGUE', 'CANCELADO']
        : ['SAIU_ENTREGA', 'CANCELADO'];
    case 'SAIU_ENTREGA':
      return ['ENTREGUE', 'CANCELADO'];
    default:
      return [];
  }
}

function getNextStepAction(
  order: Order
): { next: OrderStatus; label: string; variant: 'success' | 'primary' } | null {
  if (order.status === 'PENDENTE') {
    return { next: 'CONFIRMADO', label: 'Aceitar pedido', variant: 'success' };
  }
  if (order.status === 'CONFIRMADO') {
    return { next: 'EM_PREPARO', label: 'Iniciar preparo', variant: 'primary' };
  }
  if (order.status === 'EM_PREPARO') {
    return order.fulfillment_type === 'PICKUP'
      ? { next: 'ENTREGUE', label: 'Marcar retirado', variant: 'success' }
      : { next: 'SAIU_ENTREGA', label: 'Despachar entrega', variant: 'primary' };
  }
  if (order.status === 'SAIU_ENTREGA') {
    return { next: 'ENTREGUE', label: 'Marcar entregue', variant: 'success' };
  }
  return null;
}

export function OperationsPage({
  showToast,
  isAuthenticated,
  currentUser,
  authChecking = false,
  authError = '',
  onRetryAuth,
  onAuthSuccess,
  onSessionExpired,
  onOpenAdmin,
  storeProfile = DEFAULT_STORE_PROFILE,
}: OperationsPageProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loggingIn, setLoggingIn] = useState(false);

  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [lastUpdated, setLastUpdated] = useState<string>('');

  const [statusFilter, setStatusFilter] = useState<'ATIVOS' | 'TODOS' | OrderStatus>('ATIVOS');
  const [channelFilter, setChannelFilter] = useState<string>('TODOS');
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [autoRefresh, setAutoRefresh] = useState<boolean>(true);
  const [updatingId, setUpdatingId] = useState<number | null>(null);
  const [cancelTarget, setCancelTarget] = useState<Order | null>(null);
  const [cancelReason, setCancelReason] = useState<string>('');
  const inFlightRef = useRef(false);
  const cancelTargetRef = useRef<Order | null>(null);
  cancelTargetRef.current = cancelTarget;

  const fetchOrders = useCallback(async () => {
    if (!isAuthenticated || inFlightRef.current) return;
    try {
      inFlightRef.current = true;
      setLoading(true);
      setLoadError('');
      const res = await api.getOrders();
      setOrders(res.orders || []);
      setLastUpdated(
        new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
      );
    } catch (err) {
      const error = err as Error & { status?: number };
      if (error.status === 401) {
        onSessionExpired();
        showToast('Sessão expirada. Faça login novamente.', 'error');
        return;
      }
      setLoadError(error.message || 'Não foi possível carregar a fila de pedidos.');
    } finally {
      inFlightRef.current = false;
      setLoading(false);
    }
  }, [isAuthenticated, onSessionExpired, showToast]);

  useEffect(() => {
    if (!isAuthenticated) {
      setOrders([]);
      setLoadError('');
      setLastUpdated('');
      setCancelTarget(null);
      setCancelReason('');
      return;
    }
    if (!authChecking && !authError && currentUser) {
      fetchOrders();
    }
  }, [isAuthenticated, authChecking, authError, currentUser, fetchOrders]);

  useEffect(() => {
    if (!isAuthenticated || !autoRefresh || authChecking || authError || !currentUser) {
      return undefined;
    }
    const timer = window.setInterval(() => {
      if (document.hidden || cancelTargetRef.current || inFlightRef.current) return;
      fetchOrders();
    }, 20000);
    return () => window.clearInterval(timer);
  }, [isAuthenticated, autoRefresh, authChecking, authError, currentUser, fetchOrders]);

  async function handleLogin(e: FormEvent) {
    e.preventDefault();
    try {
      setLoggingIn(true);
      const res = await api.login(email, password);
      setPassword('');
      onAuthSuccess(res.token, res.user);
      showToast(`Bem-vindo à operação, ${res.user.name}.`, 'success');
    } catch (err) {
      showToast((err as Error).message, 'error');
    } finally {
      setLoggingIn(false);
    }
  }

  async function applyStatusChange(
    orderId: number,
    newStatus: OrderStatus,
    reason?: string
  ): Promise<boolean> {
    try {
      setUpdatingId(orderId);
      if (newStatus === 'CANCELADO') {
        await api.cancelOrder(orderId, reason);
      } else {
        await api.updateOrderStatus(orderId, newStatus, reason);
      }
      const label = ORDER_STATUS_META[newStatus]?.label || newStatus;
      showToast(`Pedido atualizado para "${label}".`, 'success');
      await fetchOrders();
      return true;
    } catch (err) {
      const error = err as Error & { status?: number };
      if (error.status === 401) {
        onSessionExpired();
      }
      showToast(error.message, 'error');
      return false;
    } finally {
      setUpdatingId(null);
    }
  }

  function requestStatusChange(order: Order, nextStatus: OrderStatus) {
    if (nextStatus === order.status) return;
    if (nextStatus === 'CANCELADO') {
      setCancelReason('');
      setCancelTarget(order);
      return;
    }
    applyStatusChange(order.id, nextStatus);
  }

  const counts = useMemo(() => {
    const map: Record<string, number> = {
      ATIVOS: 0,
      TODOS: orders.length,
    };
    for (const st of STATUS_OPTIONS) map[st] = 0;
    for (const o of orders) {
      map[o.status] = (map[o.status] || 0) + 1;
      if (ACTIVE_STATUSES.includes(o.status)) {
        map.ATIVOS += 1;
      }
    }
    return map;
  }, [orders]);

  const visibleOrders = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return orders.filter((o) => {
      if (statusFilter === 'ATIVOS' && !ACTIVE_STATUSES.includes(o.status)) return false;
      if (statusFilter !== 'ATIVOS' && statusFilter !== 'TODOS' && o.status !== statusFilter) {
        return false;
      }
      const ch = o.source_channel || 'DOCIE';
      if (channelFilter !== 'TODOS' && ch !== channelFilter) return false;
      if (q) {
        const matchesCode = (o.order_code || '').toLowerCase().includes(q);
        const matchesName = (o.customer_name || '').toLowerCase().includes(q);
        const matchesPhone = (o.customer_phone || '').toLowerCase().includes(q);
        if (!matchesCode && !matchesName && !matchesPhone) return false;
      }
      return true;
    });
  }, [orders, statusFilter, channelFilter, searchTerm]);

  const canOpenAdmin = Boolean(
    currentUser && ['OWNER', 'ADMIN', 'MANAGER'].includes(currentUser.role)
  );

  if (!isAuthenticated) {
    return (
      <main className="container">
        <div className="admin-login-wrap">
          <form onSubmit={handleLogin}>
            <Card style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div style={{ textAlign: 'center' }}>
                <div
                  className="brand-monogram"
                  style={{ margin: '0 auto 12px', width: 52, height: 52, fontSize: '1.6rem' }}
                  aria-hidden="true"
                >
                  {storeProfile?.logo_url ? (
                    <img src={resolveAssetUrl(storeProfile.logo_url)} alt="" />
                  ) : (
                    (storeProfile?.store_name || 'D').trim().charAt(0).toUpperCase()
                  )}
                </div>
                <h1 style={{ fontSize: '1.8rem' }}>Fila de Operação</h1>
                <p className="muted" style={{ marginTop: 6 }}>
                  Entre com sua conta da equipe para aceitar pedidos, iniciar o preparo e atualizar entregas em tempo real.
                </p>
              </div>

              <FormField label="E-mail de acesso" required>
                <input
                  type="email"
                  required
                  className="input"
                  autoComplete="email"
                  placeholder="equipe@sua-loja.com.br"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </FormField>

              <FormField label="Senha" required>
                <input
                  type="password"
                  required
                  className="input"
                  autoComplete="current-password"
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </FormField>

              <Button type="submit" fullWidth size="lg" loading={loggingIn}>
                {loggingIn ? 'Entrando...' : 'Entrar na operação'}
              </Button>
            </Card>
          </form>
        </div>
      </main>
    );
  }

  if (authChecking) {
    return (
      <main className="container" style={{ paddingTop: 28 }}>
        <LoadingState
          title="Verificando acesso..."
          description="Validando sua sessão operacional."
          rows={3}
        />
      </main>
    );
  }

  if (authError || !currentUser) {
    return (
      <main className="container" style={{ paddingTop: 28 }}>
        <ErrorState
          title="Não foi possível validar sua sessão"
          message={authError || 'Tente novamente para carregar a fila de operação.'}
          onRetry={onRetryAuth}
        />
      </main>
    );
  }

  return (
    <main className="ops-shell">
      <Card>
        <div className="ops-toolbar">
          <div className="ops-toolbar-head">
            <div>
              <h1 className="ops-title">Fila de Produção e Entregas</h1>
              <div className="ops-meta-row">
                <span className="muted">
                  Atualização rápida com um toque para cozinha e expedição.
                </span>
                {lastUpdated && (
                  <Badge tone="neutral">Atualizado às {lastUpdated}</Badge>
                )}
              </div>
            </div>

            <div className="ops-actions-top" style={{ flexWrap: 'wrap' }}>
              <label
                className="flex-gap"
                style={{ fontSize: '0.82rem', color: 'var(--ink-muted)', cursor: 'pointer' }}
              >
                <input
                  type="checkbox"
                  checked={autoRefresh}
                  onChange={(e) => setAutoRefresh(e.target.checked)}
                />
                <span>Auto (20s)</span>
              </label>
              {canOpenAdmin && onOpenAdmin && (
                <Button variant="secondary" size="sm" onClick={onOpenAdmin}>
                  Abrir gestão
                </Button>
              )}
              <Button
                variant="primary"
                size="sm"
                loading={loading}
                leftIcon={<RefreshIcon size={15} />}
                onClick={fetchOrders}
              >
                Atualizar fila
              </Button>
            </div>
          </div>

          <div className="ops-stats-strip">
            <div className="ops-stat-pill">
              <span className="ops-stat-label">Na fila ativa</span>
              <span className="ops-stat-value" style={{ color: 'var(--accent)' }}>
                {counts.ATIVOS}
              </span>
            </div>
            <div className="ops-stat-pill">
              <span className="ops-stat-label">Aguardando aceite</span>
              <span className="ops-stat-value" style={{ color: 'var(--gold)' }}>
                {counts.PENDENTE}
              </span>
            </div>
            <div className="ops-stat-pill">
              <span className="ops-stat-label">Em preparo</span>
              <span className="ops-stat-value" style={{ color: 'var(--purple)' }}>
                {counts.EM_PREPARO}
              </span>
            </div>
            <div className="ops-stat-pill">
              <span className="ops-stat-label">Em entrega</span>
              <span className="ops-stat-value" style={{ color: 'var(--teal)' }}>
                {counts.SAIU_ENTREGA}
              </span>
            </div>
          </div>

          <div className="ops-filters">
            <div className="ops-chips-scroll" role="group" aria-label="Filtrar por etapa">
              <button
                type="button"
                className={`chip ${statusFilter === 'ATIVOS' ? 'active' : ''}`}
                onClick={() => setStatusFilter('ATIVOS')}
              >
                Fila ativa ({counts.ATIVOS})
              </button>
              {STATUS_OPTIONS.map((st) => (
                <button
                  key={st}
                  type="button"
                  className={`chip ${statusFilter === st ? 'active' : ''}`}
                  onClick={() => setStatusFilter(st)}
                >
                  {ORDER_STATUS_META[st].label} ({counts[st] || 0})
                </button>
              ))}
              <button
                type="button"
                className={`chip ${statusFilter === 'TODOS' ? 'active' : ''}`}
                onClick={() => setStatusFilter('TODOS')}
              >
                Todos ({counts.TODOS})
              </button>
            </div>

            <div className="ops-chips-scroll" role="group" aria-label="Filtrar por canal">
              {[
                { id: 'TODOS', label: 'Todos os canais' },
                { id: 'DOCIE', label: 'Loja Dociê' },
                { id: 'IFOOD', label: 'iFood' },
                { id: 'QUERO_DELIVERY', label: 'Quero Delivery' },
              ].map((ch) => (
                <button
                  key={ch.id}
                  type="button"
                  className={`chip ${channelFilter === ch.id ? 'active' : ''}`}
                  onClick={() => setChannelFilter(ch.id)}
                >
                  {ch.label}
                </button>
              ))}
            </div>

            <div>
              <input
                type="search"
                aria-label="Buscar pedido por código ou cliente"
                className="input"
                placeholder="Buscar por código (DOC-...), cliente ou telefone..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
            </div>
          </div>
        </div>
      </Card>

      {loading && orders.length === 0 ? (
        <LoadingState
          title="Carregando fila de pedidos..."
          description="Buscando os pedidos mais recentes da loja e canais integrados."
          rows={4}
        />
      ) : loadError && orders.length === 0 ? (
        <ErrorState
          title="Falha ao carregar fila"
          message={loadError}
          onRetry={fetchOrders}
        />
      ) : visibleOrders.length === 0 ? (
        <EmptyState
          icon={<ReceiptIcon size={22} />}
          title="Nenhum pedido neste filtro"
          description="Quando novos pedidos chegarem na loja ou nos canais parceiros, eles aparecerão aqui."
          action={
            statusFilter !== 'TODOS' || channelFilter !== 'TODOS' ? (
              <Button
                variant="secondary"
                onClick={() => {
                  setStatusFilter('TODOS');
                  setChannelFilter('TODOS');
                }}
              >
                Ver todos os pedidos
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="ops-grid">
          {visibleOrders.map((order) => {
            const meta = ORDER_STATUS_META[order.status] || {
              label: order.status,
              color: 'badge-neutral',
            };
            const channel = CHANNEL_META[order.source_channel || 'DOCIE'] || CHANNEL_META.DOCIE;
            const fulfillment = order.fulfillment_type || 'DELIVERY';
            const fulfillmentMeta =
              FULFILLMENT_TYPE_META[fulfillment] || FULFILLMENT_TYPE_META.DELIVERY;
            const paymentMeta =
              PAYMENT_STATUS_META[order.payment_status || 'AGUARDANDO_PAGAMENTO'] ||
              PAYMENT_STATUS_META.AGUARDANDO_PAGAMENTO;
            const nextAction = getNextStepAction(order);
            const allowedNext =
              Array.isArray(order.allowedNextStatuses)
                ? order.allowedNextStatuses
                : computeFallbackNextStatuses(order.status, fulfillment);
            const selectOptions: OrderStatus[] = [
              order.status,
              ...allowedNext.filter((st) => st !== order.status),
            ];
            const canCancel = allowedNext.includes('CANCELADO');
            const isUpdating = updatingId === order.id;

            return (
              <article key={order.id} className={`ops-card status-${order.status}`}>
                <div className="ops-card-head">
                  <div>
                    <div className="flex-gap" style={{ flexWrap: 'wrap' }}>
                      <span className="ops-code">{order.order_code}</span>
                      <Badge tone={channel.tone}>{channel.label}</Badge>
                      <Badge tone={fulfillmentMeta.tone as BadgeTone}>
                        {fulfillmentMeta.label}
                      </Badge>
                      {order.external_display_id && (
                        <span className="muted tabular">{order.external_display_id}</span>
                      )}
                    </div>
                    <div className="muted">{formatDateTime(order.created_at)}</div>
                  </div>
                  <Badge tone={STATUS_TONE[order.status] || 'neutral'} size="md">
                    {meta.label}
                  </Badge>
                </div>

                {order.stock_conflict && (
                  <div className="stock-conflict-box">
                    <AlertTriangleIcon size={15} />
                    <span>
                      Conflito de estoque: pedido externo acima do saldo. Confirme ou cancele.
                    </span>
                  </div>
                )}

                <div className="ops-items-list">
                  {(order.items || []).map((it) => (
                    <div key={it.id} style={{ paddingBottom: 4 }}>
                      <div className="ops-item-line">
                        <span>
                          <span className="ops-item-qty">{it.quantity}×</span>
                          {it.item_name_snapshot}
                        </span>
                        <span className="muted">{formatBRL(it.line_total)}</span>
                      </div>
                      {Array.isArray(it.options_snapshot_json) &&
                        it.options_snapshot_json.length > 0 && (
                          <div className="muted" style={{ fontSize: '0.78rem', paddingLeft: 20 }}>
                            {it.options_snapshot_json
                              .map((opt) => `${opt.groupName}: ${opt.optionName}`)
                              .join(' · ')}
                          </div>
                        )}
                      {it.notes && (
                        <div className="muted" style={{ fontSize: '0.78rem', paddingLeft: 20 }}>
                          Obs.: {it.notes}
                        </div>
                      )}
                    </div>
                  ))}
                </div>

                {order.notes && (
                  <div className="order-note-box">
                    <strong>Observação:</strong> {order.notes}
                  </div>
                )}

                {order.status === 'CANCELADO' && order.cancellation_reason && (
                  <div className="order-note-box" style={{ color: 'var(--red)' }}>
                    <strong>Cancelamento:</strong> {order.cancellation_reason}
                  </div>
                )}

                <div>
                  <div className="flex-between">
                    <strong>{order.customer_name}</strong>
                    <strong className="tabular">{formatBRL(order.total)}</strong>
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
                  <div className="muted flex-between" style={{ marginTop: 4, gap: 6, flexWrap: 'wrap' }}>
                    <span>{order.customer_phone || 'Sem telefone'}</span>
                    <div className="flex-gap">
                      <Badge tone={paymentMeta.tone as BadgeTone}>
                        {paymentMeta.label}
                      </Badge>
                      <Badge tone="neutral">{order.payment_method}</Badge>
                    </div>
                  </div>
                </div>

                {Array.isArray(order.statusHistory) && order.statusHistory.length > 0 && (
                  <details style={{ fontSize: '0.8rem' }}>
                    <summary style={{ cursor: 'pointer', color: 'var(--ink-muted)' }}>
                      Histórico ({order.statusHistory.length})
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

                <div className="ops-primary-actions">
                  {nextAction && (
                    <Button
                      variant={nextAction.variant}
                      size="lg"
                      fullWidth
                      loading={isUpdating}
                      leftIcon={<CheckIcon size={16} />}
                      onClick={() => requestStatusChange(order, nextAction.next)}
                    >
                      {isUpdating ? 'Atualizando...' : nextAction.label}
                    </Button>
                  )}

                  <div className="ops-secondary-actions">
                    {canCancel && (
                      <Button
                        variant="danger"
                        size="sm"
                        disabled={isUpdating}
                        onClick={() => {
                          setCancelReason('');
                          setCancelTarget(order);
                        }}
                      >
                        Cancelar
                      </Button>
                    )}

                    <select
                      aria-label={`Alterar status do pedido ${order.order_code}`}
                      className="input"
                      disabled={isUpdating || allowedNext.length === 0}
                      value={order.status}
                      onChange={(e) =>
                        requestStatusChange(order, e.target.value as OrderStatus)
                      }
                    >
                      {selectOptions.map((st) => (
                        <option key={st} value={st}>
                          {ORDER_STATUS_META[st]?.label || st}
                        </option>
                      ))}
                    </select>
                  </div>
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
              Esta ação marca o pedido como cancelado e estorna automaticamente os insumos, produtos preparados e cupom utilizado.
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
          const ok = await applyStatusChange(cancelTarget.id, 'CANCELADO', cancelReason);
          if (ok) {
            setCancelTarget(null);
            setCancelReason('');
          }
        }}
      />
    </main>
  );
}
