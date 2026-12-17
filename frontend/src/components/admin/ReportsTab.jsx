import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../api/client.js';
import { formatBRL, formatDateTime } from '../../utils/format.js';
import {
  ActivityIcon,
  AlertTriangleIcon,
  DownloadIcon,
  RefreshIcon,
} from '../Icons.jsx';
import {
  Badge,
  Button,
  Card,
  ErrorState,
  FormField,
  LoadingState,
  ResponsiveDataView,
  StatusBanner,
} from '../ui';

const PRESET_OPTIONS = [
  { id: 'today', label: 'Hoje' },
  { id: '7d', label: '7 dias' },
  { id: '30d', label: '30 dias' },
  { id: '90d', label: '90 dias' },
  { id: 'all', label: 'Todo período' },
];

const PAYMENT_METHOD_LABELS = {
  PIX: 'Pix',
  CARTAO_ENTREGA: 'Cartão na entrega',
  DINHEIRO: 'Dinheiro',
  CARTAO_ONLINE: 'Cartão / Checkout online',
};

const CHANNEL_LABELS = {
  DOCIE: 'Loja própria',
  IFOOD: 'iFood',
  QUERO_DELIVERY: 'Quero Delivery',
};

export function ReportsTab({ canAccessSettings = false, showToast }) {
  const [preset, setPreset] = useState('30d');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [exportingType, setExportingType] = useState('');
  const [salesReport, setSalesReport] = useState(null);
  const [productsReport, setProductsReport] = useState(null);
  const [stockReport, setStockReport] = useState(null);
  const [observability, setObservability] = useState(null);

  const buildQueryParams = useCallback(() => {
    if (fromDate || toDate) {
      return {
        ...(fromDate ? { from: fromDate } : {}),
        ...(toDate ? { to: toDate } : {}),
      };
    }
    return { preset };
  }, [fromDate, preset, toDate]);

  const loadReports = useCallback(async () => {
    try {
      setLoading(true);
      setLoadError('');
      const params = buildQueryParams();
      const requests = [
        api.getSalesReport(params),
        api.getProductsReport(params),
        api.getStockReport(params),
      ];
      if (canAccessSettings) {
        requests.push(api.getObservability({ hours: 24 }));
      }
      const [sales, products, stock, obs] = await Promise.all(requests);
      setSalesReport(sales);
      setProductsReport(products);
      setStockReport(stock);
      setObservability(obs || null);
    } catch (err) {
      setLoadError(err.message || 'Erro ao carregar relatórios.');
      showToast?.(err.message || 'Erro ao carregar relatórios.', 'error');
    } finally {
      setLoading(false);
    }
  }, [buildQueryParams, canAccessSettings, showToast]);

  useEffect(() => {
    loadReports();
  }, [loadReports]);

  async function handleExport(type) {
    try {
      setExportingType(type);
      const { filename } = await api.exportReportCsv(type, buildQueryParams());
      showToast?.(`Arquivo ${filename} exportado com sucesso.`, 'success');
    } catch (err) {
      showToast?.(err.message || 'Erro ao exportar CSV.', 'error');
    } finally {
      setExportingType('');
    }
  }

  function handleSelectPreset(nextPreset) {
    setFromDate('');
    setToDate('');
    setPreset(nextPreset);
  }

  const dailySeries = salesReport?.dailySeries || [];
  const maxDailyRevenue = dailySeries.reduce((max, item) => Math.max(max, item.revenue || 0), 0);

  const webhookAlerts = observability?.webhookAlerts || null;
  const totalAlerts = webhookAlerts?.totalAlerts || 0;
  const allAlertRows = [
    ...(webhookAlerts?.paymentWebhookFailures || []).map((a) => ({
      ...a,
      key: `pay-${a.id}`,
      detail: `Webhook pagamento • ${a.provider}${a.topic ? ` (${a.topic})` : ''}`,
    })),
    ...(webhookAlerts?.channelErrors || []).map((a) => ({
      ...a,
      key: `ch-${a.id}`,
      detail: `Canal ${a.displayName || a.provider}`,
    })),
    ...(webhookAlerts?.externalIntegrationFailures || []).map((a) => ({
      ...a,
      key: `ext-${a.id}`,
      detail: `Integração ${a.provider} (${a.operation})`,
      message: a.errorCode ? `${a.status} — ${a.errorCode}` : a.status,
    })),
  ];

  const productColumns = [
    {
      key: 'name',
      header: 'Produto',
      isTitle: true,
      cell: (item) => (
        <div>
          <strong>{item.name}</strong>
          <div className="muted" style={{ fontSize: '0.78rem' }}>
            {item.category}
          </div>
        </div>
      ),
    },
    {
      key: 'quantitySold',
      header: 'Qtd. vendida',
      align: 'right',
      cell: (item) => <span className="tabular">{item.quantitySold}</span>,
    },
    {
      key: 'ordersCount',
      header: 'Pedidos',
      align: 'right',
      cell: (item) => <span className="tabular">{item.ordersCount}</span>,
    },
    {
      key: 'grossRevenue',
      header: 'Receita bruta',
      align: 'right',
      cell: (item) => <strong className="tabular">{formatBRL(item.grossRevenue)}</strong>,
    },
    {
      key: 'estimatedMarginPercent',
      header: 'Margem est.',
      align: 'right',
      cell: (item) => (
        <Badge tone={item.estimatedMarginPercent >= 40 ? 'success' : item.estimatedMarginPercent > 0 ? 'info' : 'neutral'}>
          {item.estimatedMarginPercent.toFixed(1)}%
        </Badge>
      ),
    },
  ];

  const stockColumns = [
    {
      key: 'name',
      header: 'Insumo',
      isTitle: true,
      cell: (item) => (
        <div>
          <strong>{item.name}</strong>
          <div className="muted" style={{ fontSize: '0.78rem' }}>
            {item.category} {item.sku ? `• ${item.sku}` : ''}
          </div>
        </div>
      ),
    },
    {
      key: 'quantity',
      header: 'Saldo atual',
      align: 'right',
      cell: (item) => (
        <span className="tabular">
          {item.quantity} {item.unit}
        </span>
      ),
    },
    {
      key: 'minQuantity',
      header: 'Mínimo',
      align: 'right',
      cell: (item) => (
        <span className="tabular muted">
          {item.minQuantity} {item.unit}
        </span>
      ),
    },
    {
      key: 'estimatedValue',
      header: 'Valor em estoque',
      align: 'right',
      cell: (item) => <span className="tabular">{formatBRL(item.estimatedValue)}</span>,
    },
    {
      key: 'status',
      header: 'Situação',
      cell: (item) =>
        item.isOutOfStock ? (
          <Badge tone="danger">Esgotado</Badge>
        ) : item.isLowStock ? (
          <Badge tone="warning">Estoque baixo</Badge>
        ) : (
          <Badge tone="success">Regular</Badge>
        ),
    },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <Card
        title="Relatórios e Observabilidade"
        subtitle="Filtre o período para acompanhar vendas, ticket médio, desempenho do cardápio, posição de estoque e saúde da API."
      >
        <div className="reports-toolbar">
          <div className="reports-presets" role="group" aria-label="Filtro rápido de período">
            {PRESET_OPTIONS.map((opt) => {
              const active = !fromDate && !toDate && preset === opt.id;
              return (
                <Button
                  key={opt.id}
                  variant={active ? 'primary' : 'secondary'}
                  size="sm"
                  onClick={() => handleSelectPreset(opt.id)}
                >
                  {opt.label}
                </Button>
              );
            })}
          </div>

          <div className="reports-dates">
            <FormField label="De" className="reports-date-field">
              <input
                type="date"
                className="input"
                aria-label="Data inicial"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
              />
            </FormField>
            <FormField label="Até" className="reports-date-field">
              <input
                type="date"
                className="input"
                aria-label="Data final"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
              />
            </FormField>
            <Button
              variant="secondary"
              size="sm"
              leftIcon={<RefreshIcon size={15} />}
              onClick={loadReports}
              loading={loading}
            >
              Atualizar
            </Button>
          </div>
        </div>

        <div className="reports-export-bar">
          <span className="muted" style={{ fontSize: '0.84rem' }}>
            Exportação CSV (UTF-8 com proteção contra injeção de fórmulas):
          </span>
          <div className="flex-gap" style={{ flexWrap: 'wrap' }}>
            <Button
              variant="secondary"
              size="sm"
              leftIcon={<DownloadIcon size={15} />}
              loading={exportingType === 'sales'}
              onClick={() => handleExport('sales')}
            >
              Vendas CSV
            </Button>
            <Button
              variant="secondary"
              size="sm"
              leftIcon={<DownloadIcon size={15} />}
              loading={exportingType === 'products'}
              onClick={() => handleExport('products')}
            >
              Produtos CSV
            </Button>
            <Button
              variant="secondary"
              size="sm"
              leftIcon={<DownloadIcon size={15} />}
              loading={exportingType === 'stock'}
              onClick={() => handleExport('stock')}
            >
              Estoque CSV
            </Button>
          </div>
        </div>
      </Card>

      {loading && !salesReport ? (
        <LoadingState
          title="Calculando relatórios..."
          description="Consolidando vendas, produtos, movimentações de estoque e métricas operacionais."
          rows={4}
        />
      ) : loadError && !salesReport ? (
        <ErrorState
          title="Erro ao carregar relatórios"
          message={loadError}
          onRetry={loadReports}
        />
      ) : (
        <>
          {salesReport && (
            <>
              <div className="kpi-grid" style={{ marginBottom: 0 }}>
                <div className="kpi-card">
                  <div className="kpi-label">Vendas no período</div>
                  <div className="kpi-value" style={{ color: 'var(--accent)' }}>
                    {formatBRL(salesReport.summary.totalRevenue)}
                  </div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">Pedidos válidos</div>
                  <div className="kpi-value">{salesReport.summary.activeOrdersCount}</div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">Ticket médio</div>
                  <div className="kpi-value" style={{ color: 'var(--blue)' }}>
                    {formatBRL(salesReport.summary.averageTicket)}
                  </div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">Receita paga</div>
                  <div className="kpi-value" style={{ color: 'var(--green)' }}>
                    {formatBRL(salesReport.summary.paidRevenue)}
                  </div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">Cancelamentos</div>
                  <div
                    className="kpi-value"
                    style={{
                      color:
                        salesReport.summary.cancelledOrdersCount > 0 ? 'var(--red)' : 'var(--ink)',
                    }}
                  >
                    {salesReport.summary.cancelledOrdersCount} ({salesReport.summary.cancellationRate}%)
                  </div>
                </div>
              </div>

              <div className="reports-split-grid">
                <Card
                  title="Evolução diária de vendas"
                  subtitle="Faturamento diário (pedidos não cancelados) no intervalo selecionado."
                >
                  {dailySeries.length === 0 ? (
                    <p className="muted">Sem pedidos registrados neste período.</p>
                  ) : (
                    <div className="reports-bars-list">
                      {dailySeries.slice(-14).map((entry) => {
                        const pct =
                          maxDailyRevenue > 0
                            ? Math.max(4, Math.round((entry.revenue / maxDailyRevenue) * 100))
                            : 0;
                        return (
                          <div key={entry.day} className="reports-bar-row">
                            <span className="reports-bar-day tabular">{entry.day}</span>
                            <div className="reports-bar-track" aria-hidden="true">
                              <div className="reports-bar-fill" style={{ width: `${pct}%` }} />
                            </div>
                            <span className="reports-bar-val tabular">
                              {formatBRL(entry.revenue)} ({entry.ordersCount})
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </Card>

                <Card
                  title="Canais e meios de pagamento"
                  subtitle="Distribuição de receita e pedidos por origem e forma de pagamento."
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                    <div>
                      <div className="kpi-label" style={{ marginBottom: 6 }}>
                        Por canal
                      </div>
                      {salesReport.byChannel.length === 0 ? (
                        <p className="muted">Nenhum canal movimentado.</p>
                      ) : (
                        <div className="reports-breakdown-list">
                          {salesReport.byChannel.map((row) => (
                            <div key={row.channel} className="reports-breakdown-item">
                              <span>{CHANNEL_LABELS[row.channel] || row.channel}</span>
                              <strong className="tabular">
                                {formatBRL(row.revenue)} • {row.ordersCount} ped.
                              </strong>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <div style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
                      <div className="kpi-label" style={{ marginBottom: 6 }}>
                        Por meio de pagamento
                      </div>
                      {salesReport.byPaymentMethod.length === 0 ? (
                        <p className="muted">Nenhum pagamento registrado.</p>
                      ) : (
                        <div className="reports-breakdown-list">
                          {salesReport.byPaymentMethod.map((row) => (
                            <div key={row.paymentMethod} className="reports-breakdown-item">
                              <span>
                                {PAYMENT_METHOD_LABELS[row.paymentMethod] || row.paymentMethod}
                              </span>
                              <strong className="tabular">
                                {formatBRL(row.revenue)} • {row.paidOrdersCount}/{row.ordersCount} pago(s)
                              </strong>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </Card>
              </div>
            </>
          )}

          {productsReport && (
            <Card
              title="Relatório de produtos"
              subtitle={`${productsReport.summary.totalUnitsSold} unidade(s) vendida(s) em ${productsReport.summary.distinctProductsSold} item(ns) no período.`}
            >
              <ResponsiveDataView
                items={productsReport.items}
                keyExtractor={(item) => `${item.menuItemId || 'custom'}-${item.name}`}
                columns={productColumns}
                emptyTitle="Nenhuma venda de produto no período"
                emptyDescription="Assim que pedidos forem concluídos ou confirmados, os itens aparecerão aqui."
              />
            </Card>
          )}

          {stockReport && (
            <Card
              title="Relatório de estoque e movimentações"
              subtitle={`${stockReport.summary.totalItems} insumo(s) ativos • ${stockReport.summary.lowStockCount} em atenção • Valor estimado ${formatBRL(stockReport.summary.totalEstimatedValue)}.`}
            >
              {stockReport.movementsSummary.length > 0 && (
                <div className="reports-movements-pills">
                  {stockReport.movementsSummary.map((m) => (
                    <Badge key={m.movementType} tone="info" size="md">
                      {m.movementType}: {m.count} ({m.totalDelta >= 0 ? `+${m.totalDelta}` : m.totalDelta})
                    </Badge>
                  ))}
                </div>
              )}
              <ResponsiveDataView
                items={stockReport.items}
                keyExtractor={(item) => item.id}
                columns={stockColumns}
                emptyTitle="Nenhum insumo cadastrado"
                emptyDescription="Cadastre insumos na aba Estoque para acompanhar saldo, alertas e movimentações."
              />
            </Card>
          )}

          {canAccessSettings && observability && (
            <Card
              title="Observabilidade, latência e alertas de webhook"
              subtitle="Telemetria em tempo real do servidor, taxa de erros HTTP e falhas de webhooks nas últimas 24h."
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                {totalAlerts > 0 ? (
                  <StatusBanner tone="warning">
                    <strong>{totalAlerts} alerta(s) de webhook/integração nas últimas 24h:</strong> revise as falhas abaixo para evitar perda de confirmação de pagamento ou sincronização de canal.
                  </StatusBanner>
                ) : (
                  <StatusBanner tone="success">
                    <strong>Webhooks e integrações saudáveis:</strong> nenhuma falha de webhook ou circuito aberto registrado nas últimas 24 horas.
                  </StatusBanner>
                )}

                <div className="kpi-grid" style={{ marginBottom: 0 }}>
                  <div className="kpi-card">
                    <div className="kpi-label">Requisições monitoradas</div>
                    <div className="kpi-value">{observability.http?.totalRequests ?? 0}</div>
                  </div>
                  <div className="kpi-card">
                    <div className="kpi-label">Taxa de erro 5xx</div>
                    <div
                      className="kpi-value"
                      style={{
                        color:
                          (observability.http?.errorCount ?? 0) > 0 ? 'var(--red)' : 'var(--green)',
                      }}
                    >
                      {observability.http?.errorRatePercent ?? 0}%
                    </div>
                  </div>
                  <div className="kpi-card">
                    <div className="kpi-label">Latência p50 / p95</div>
                    <div className="kpi-value" style={{ fontSize: '1.35rem' }}>
                      {observability.http?.latencyMs?.p50 ?? 0}ms / {observability.http?.latencyMs?.p95 ?? 0}ms
                    </div>
                  </div>
                  <div className="kpi-card">
                    <div className="kpi-label">Uptime / RSS</div>
                    <div className="kpi-value" style={{ fontSize: '1.35rem' }}>
                      {observability.process?.uptimeSeconds ?? 0}s • {observability.process?.memoryRssMb ?? 0}MB
                    </div>
                  </div>
                </div>

                {allAlertRows.length > 0 && (
                  <div className="reports-alerts-list">
                    {allAlertRows.map((alert) => (
                      <div key={alert.key} className="reports-alert-item">
                        <div className="flex-between" style={{ gap: 8, flexWrap: 'wrap' }}>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
                            <AlertTriangleIcon size={15} />
                            <span>{alert.detail}</span>
                          </span>
                          <Badge tone={alert.severity === 'CRITICAL' ? 'danger' : 'warning'}>
                            {alert.severity}
                          </Badge>
                        </div>
                        <div className="muted" style={{ fontSize: '0.84rem', marginTop: 4 }}>
                          {alert.message}
                        </div>
                        {alert.createdAt && (
                          <div className="muted" style={{ fontSize: '0.76rem', marginTop: 4 }}>
                            {formatDateTime(alert.createdAt)}
                            {alert.requestId ? ` • requestId: ${alert.requestId}` : ''}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                <div className="muted" style={{ fontSize: '0.82rem', display: 'flex', alignItems: 'center', gap: 6 }}>
                  <ActivityIcon size={14} />
                  <span>
                    Health endpoints ativos: <code>/api/v1/health</code>, <code>/api/v1/health/live</code> e <code>/api/v1/health/ready</code>.
                  </span>
                </div>
              </div>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
