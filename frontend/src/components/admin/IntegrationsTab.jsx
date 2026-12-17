import React, { useEffect, useRef, useState } from 'react';
import { api, getApiOrigin } from '../../api/client.js';
import { formatBRL, formatDateTime } from '../../utils/format.js';
import { CheckIcon, CopyIcon, LinkIcon, RefreshIcon } from '../Icons.jsx';
import { ResponsiveDataView } from '../ui';

const RECEIVE_MODE_OPTIONS = [
  { value: 'HYBRID', label: 'Híbrido (Webhook + Polling)' },
  { value: 'WEBHOOK', label: 'Webhook (tempo real)' },
  { value: 'POLLING', label: 'Polling (busca periódica)' },
];

function getWebhookUrl(provider) {
  return `${getApiOrigin()}/api/webhooks/${String(provider).toLowerCase()}`;
}

export function IntegrationsTab({ menuItems = [], onReloadOrders, showToast }) {
  const [loading, setLoading] = useState(true);
  const [integrations, setIntegrations] = useState([]);
  const [syncQueue, setSyncQueue] = useState([]);
  const [recentEvents, setRecentEvents] = useState([]);
  const [drafts, setDrafts] = useState({});
  const [savingProvider, setSavingProvider] = useState('');
  const [syncingProvider, setSyncingProvider] = useState('');
  const [simulatingProvider, setSimulatingProvider] = useState('');
  const [simMenuId, setSimMenuId] = useState('');
  const [simQty, setSimQty] = useState(1);
  const [copiedProvider, setCopiedProvider] = useState('');
  const [externalData, setExternalData] = useState(null);
  const [testEmailTo, setTestEmailTo] = useState('');
  const [sendingTestEmail, setSendingTestEmail] = useState(false);
  const copyTimerRef = useRef(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  async function loadIntegrations() {
    try {
      setLoading(true);
      const [res, extRes] = await Promise.all([
        api.getIntegrations(),
        api.getExternalIntegrations().catch(() => null),
      ]);
      const list = res.integrations || [];
      setIntegrations(list);
      setSyncQueue(res.syncQueue || []);
      setRecentEvents(res.recentEvents || []);
      if (extRes) setExternalData(extRes);

      const nextDrafts = {};
      for (const item of list) {
        nextDrafts[item.provider] = {
          enabled: Boolean(item.enabled),
          sandboxMode: Boolean(item.sandbox_mode),
          receiveMode: item.receive_mode || 'HYBRID',
          merchantId: item.merchant_id || '',
          commissionPct: item.commission_pct ?? 0,
          safetyBuffer: item.safety_buffer ?? 2,
          resumeMargin: item.resume_margin ?? 2,
          autoAccept: Boolean(item.auto_accept),
          autoPauseOutOfStock: Boolean(item.auto_pause_out_of_stock),
          webhookSecret: '',
          clientId: '',
          clientSecret: '',
          apiToken: '',
        };
      }
      setDrafts(nextDrafts);
      if (!simMenuId && menuItems.length > 0) {
        setSimMenuId(String(menuItems[0].id));
      }
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadIntegrations();
  }, []);

  function updateDraft(provider, field, value) {
    setDrafts((prev) => ({
      ...prev,
      [provider]: {
        ...(prev[provider] || {}),
        [field]: value,
      },
    }));
  }

  async function handleSave(e, provider) {
    e.preventDefault();
    try {
      setSavingProvider(provider);
      const draft = drafts[provider] || {};
      await api.updateIntegration(provider, draft);
      showToast(`Configurações de ${provider === 'IFOOD' ? 'iFood' : 'Quero Delivery'} salvas.`, 'success');
      await loadIntegrations();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setSavingProvider('');
    }
  }

  async function handleSync(provider) {
    try {
      setSyncingProvider(provider);
      const res = await api.syncIntegration(provider);
      showToast(
        `Sincronização concluída: ${res.syncedCount} item(ns) atualizado(s), ${res.polledCount} evento(s) lido(s).`,
        'success'
      );
      await loadIntegrations();
      if (onReloadOrders) await onReloadOrders();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setSyncingProvider('');
    }
  }

  async function handleSimulateOrder(provider) {
    try {
      setSimulatingProvider(provider);
      const res = await api.simulateChannelOrder(provider, {
        menuItemId: simMenuId ? Number(simMenuId) : undefined,
        quantity: Number(simQty) || 1,
      });
      const conflictMsg = res.order?.stock_conflict ? ' (com conflito de estoque sinalizado)' : '';
      const queuedMsg =
        res.queuedSyncs?.length > 0
          ? ` ${res.queuedSyncs.length} pausa(s) automática(s) enfileirada(s).`
          : '';
      showToast(
        `Pedido simulado ${res.order?.order_code} recebido${conflictMsg}.${queuedMsg}`,
        res.order?.stock_conflict ? 'info' : 'success'
      );
      await loadIntegrations();
      if (onReloadOrders) await onReloadOrders();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setSimulatingProvider('');
    }
  }

  async function handleSendTestEmail(e) {
    e.preventDefault();
    try {
      setSendingTestEmail(true);
      const res = await api.sendTestTransactionalEmail(testEmailTo.trim() || undefined);
      if (res.sent) {
        showToast('E-mail de teste enviado via Resend.', 'success');
      } else if (res.reason === 'quota_exceeded') {
        showToast('Cota gratuita do Resend atingida para o período.', 'error');
      } else if (res.reason === 'unconfigured') {
        showToast('Configure RESEND_API_KEY e EMAIL_FROM no backend para habilitar envios.', 'info');
      } else {
        showToast('Não foi possível enviar o e-mail de teste no momento.', 'error');
      }
      await loadIntegrations();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setSendingTestEmail(false);
    }
  }

  async function copyWebhookUrl(provider) {
    const url = getWebhookUrl(provider);
    try {
      await navigator.clipboard.writeText(url);
      setCopiedProvider(provider);
      showToast('URL de webhook copiada.', 'success');
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedProvider(''), 2500);
    } catch {
      showToast('Copie a URL manualmente.', 'info');
    }
  }

  if (loading && integrations.length === 0) {
    return <div className="card">Carregando integrações de canais...</div>;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div className="card">
        <div className="flex-between">
          <div>
            <h2 className="flex-gap" style={{ fontSize: '1.6rem' }}>
              <LinkIcon size={20} />
              <span>Canais integrados e estoque compartilhado</span>
            </h2>
            <p className="muted" style={{ margin: '4px 0 0' }}>
              Use o Dociê como hub principal para receber pedidos do iFood e Quero Delivery em modo híbrido (Webhook + Polling) com proteção automática contra venda dupla.
            </p>
          </div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={loadIntegrations}>
            <RefreshIcon size={14} />
            Atualizar status
          </button>
        </div>
      </div>

      <div className="integration-grid">
        {integrations.map((item) => {
          const draft = drafts[item.provider] || {};
          const isIfood = item.provider === 'IFOOD';
          const webhookUrl = getWebhookUrl(item.provider);

          return (
            <form
              key={item.provider}
              onSubmit={(e) => handleSave(e, item.provider)}
              className="card integration-card"
            >
              <div className="flex-between">
                <div>
                  <h3 style={{ fontSize: '1.4rem' }}>{item.display_name}</h3>
                  <div className="flex-gap" style={{ marginTop: 6 }}>
                    <span className={`badge ${item.enabled ? 'badge-green' : 'badge-neutral'}`}>
                      {item.enabled ? 'Ativo' : 'Desativado'}
                    </span>
                    <span className={`badge ${item.sandbox_mode ? 'badge-amber' : 'badge-blue'}`}>
                      {item.sandbox_mode ? 'Sandbox' : 'Produção'}
                    </span>
                    <span className="badge badge-neutral">
                      Buffer {item.safety_buffer} un.
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={syncingProvider === item.provider}
                  onClick={() => handleSync(item.provider)}
                >
                  <RefreshIcon size={14} />
                  {syncingProvider === item.provider ? 'Sincronizando...' : 'Sincronizar agora'}
                </button>
              </div>

              {item.last_error && (
                <div className="order-note-box" style={{ background: 'var(--red-soft)', color: 'var(--red)' }}>
                  Último erro: {item.last_error}
                </div>
              )}

              <div className="webhook-url-box">
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="muted" style={{ fontSize: '0.74rem', fontWeight: 600 }}>
                    Endpoint de Webhook ({item.display_name})
                  </div>
                  <div style={{ fontSize: '0.8rem', wordBreak: 'break-all' }}>{webhookUrl}</div>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => copyWebhookUrl(item.provider)}
                >
                  {copiedProvider === item.provider ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
                  {copiedProvider === item.provider ? 'Copiada' : 'Copiar URL'}
                </button>
              </div>

              <div className="form-grid">
                <div className="field">
                  <label>Modo de recepção</label>
                  <select
                    className="input"
                    value={draft.receiveMode || 'HYBRID'}
                    onChange={(e) => updateDraft(item.provider, 'receiveMode', e.target.value)}
                  >
                    {RECEIVE_MODE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="field">
                  <label>{isIfood ? 'Merchant ID (iFood)' : 'Place ID (Quero Delivery)'}</label>
                  <input
                    className="input"
                    value={draft.merchantId ?? ''}
                    onChange={(e) => updateDraft(item.provider, 'merchantId', e.target.value)}
                    placeholder={isIfood ? 'UUID da loja no iFood' : 'ID do estabelecimento'}
                  />
                </div>

                <div className="field">
                  <label>Comissão / Markup (%)</label>
                  <input
                    type="number"
                    step="0.5"
                    min="0"
                    max="60"
                    className="input"
                    value={draft.commissionPct ?? 0}
                    onChange={(e) => updateDraft(item.provider, 'commissionPct', e.target.value)}
                  />
                </div>

                <div className="field">
                  <label>Buffer de segurança (un.)</label>
                  <input
                    type="number"
                    min="0"
                    max="50"
                    className="input"
                    value={draft.safetyBuffer ?? 2}
                    onChange={(e) => updateDraft(item.provider, 'safetyBuffer', e.target.value)}
                  />
                </div>

                <div className="field">
                  <label>Margem p/ reativação (un.)</label>
                  <input
                    type="number"
                    min="0"
                    max="50"
                    className="input"
                    value={draft.resumeMargin ?? 2}
                    onChange={(e) => updateDraft(item.provider, 'resumeMargin', e.target.value)}
                  />
                </div>

                <div className="field">
                  <label>
                    Segredo do Webhook {item.hasWebhookSecret ? '(configurado)' : '(opcional)'}
                  </label>
                  <input
                    type="password"
                    className="input"
                    value={draft.webhookSecret ?? ''}
                    onChange={(e) => updateDraft(item.provider, 'webhookSecret', e.target.value)}
                    placeholder={item.hasWebhookSecret ? 'Preencha para substituir' : 'Segredo HMAC'}
                  />
                </div>

                {isIfood ? (
                  <>
                    <div className="field">
                      <label>
                        Client ID {item.clientIdPreview ? `(${item.clientIdPreview})` : ''}
                      </label>
                      <input
                        className="input"
                        value={draft.clientId ?? ''}
                        onChange={(e) => updateDraft(item.provider, 'clientId', e.target.value)}
                        placeholder={item.hasCredentials ? 'Preencha para atualizar' : 'Client ID OAuth2'}
                      />
                    </div>
                    <div className="field">
                      <label>Client Secret</label>
                      <input
                        type="password"
                        className="input"
                        value={draft.clientSecret ?? ''}
                        onChange={(e) => updateDraft(item.provider, 'clientSecret', e.target.value)}
                        placeholder={item.hasCredentials ? '••••••••' : 'Client Secret OAuth2'}
                      />
                    </div>
                  </>
                ) : (
                  <div className="field field-span-2">
                    <label>
                      Token da API (Basic) {item.hasCredentials ? '(configurado)' : ''}
                    </label>
                    <input
                      type="password"
                      className="input"
                      value={draft.apiToken ?? ''}
                      onChange={(e) => updateDraft(item.provider, 'apiToken', e.target.value)}
                      placeholder={item.hasCredentials ? 'Preencha para atualizar' : 'Token de integração'}
                    />
                  </div>
                )}
              </div>

              <div className="flex-gap" style={{ gap: 16 }}>
                <label className="flex-gap" style={{ cursor: 'pointer', fontSize: '0.86rem' }}>
                  <input
                    type="checkbox"
                    checked={Boolean(draft.enabled)}
                    onChange={(e) => updateDraft(item.provider, 'enabled', e.target.checked)}
                  />
                  Canal habilitado
                </label>
                <label className="flex-gap" style={{ cursor: 'pointer', fontSize: '0.86rem' }}>
                  <input
                    type="checkbox"
                    checked={Boolean(draft.sandboxMode)}
                    onChange={(e) => updateDraft(item.provider, 'sandboxMode', e.target.checked)}
                  />
                  Modo Sandbox
                </label>
                <label className="flex-gap" style={{ cursor: 'pointer', fontSize: '0.86rem' }}>
                  <input
                    type="checkbox"
                    checked={Boolean(draft.autoPauseOutOfStock)}
                    onChange={(e) =>
                      updateDraft(item.provider, 'autoPauseOutOfStock', e.target.checked)
                    }
                  />
                  Pausar automaticamente ao atingir buffer
                </label>
                <label className="flex-gap" style={{ cursor: 'pointer', fontSize: '0.86rem' }}>
                  <input
                    type="checkbox"
                    checked={Boolean(draft.autoAccept)}
                    onChange={(e) => updateDraft(item.provider, 'autoAccept', e.target.checked)}
                  />
                  Aceite automático
                </label>
              </div>

              <div className="flex-between" style={{ paddingTop: 6, borderTop: '1px solid var(--border)' }}>
                <div className="muted" style={{ fontSize: '0.78rem' }}>
                  Último polling: {formatDateTime(item.last_poll_at)} | Último webhook:{' '}
                  {formatDateTime(item.last_webhook_at)}
                </div>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={savingProvider === item.provider}
                >
                  {savingProvider === item.provider ? 'Salvando...' : 'Salvar configuração'}
                </button>
              </div>

              <div className="sandbox-sim-box">
                <div style={{ fontSize: '0.82rem', fontWeight: 600, marginBottom: 8 }}>
                  Simulador Sandbox (testar baixa de estoque e pausa automática)
                </div>
                <div className="flex-gap">
                  <select
                    aria-label={`Produto para simular em ${item.display_name}`}
                    className="input"
                    style={{ flex: '2 1 180px' }}
                    value={simMenuId}
                    onChange={(e) => setSimMenuId(e.target.value)}
                  >
                    {menuItems.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name} ({m.prepared_quantity ?? 0} prontos — {formatBRL(m.sale_price)})
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    min="1"
                    max="50"
                    aria-label="Quantidade simulada"
                    className="input"
                    style={{ width: 84 }}
                    value={simQty}
                    onChange={(e) => setSimQty(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={simulatingProvider === item.provider || menuItems.length === 0}
                    onClick={() => handleSimulateOrder(item.provider)}
                  >
                    {simulatingProvider === item.provider ? 'Simulando...' : 'Simular pedido'}
                  </button>
                </div>
              </div>
            </form>
          );
        })}
      </div>

      <div className="card">
        <h3 style={{ fontSize: '1.35rem', marginBottom: 12 }}>
          Fila de sincronização de catálogo (Outbox)
        </h3>
        <ResponsiveDataView
          items={syncQueue}
          keyExtractor={(q) => q.id}
          emptyTitle="Nenhuma alteração enfileirada ainda"
          emptyDescription="Quando um produto atingir o buffer de segurança ou for reabastecido, a transição aparecerá aqui."
          columns={[
            {
              key: 'product',
              header: 'Produto',
              isTitle: true,
              cell: (q) => q.menu_item_name || q.payload_json?.menuItemName || '—',
            },
            {
              key: 'created_at',
              header: 'Data',
              cell: (q) => formatDateTime(q.created_at),
            },
            {
              key: 'channel',
              header: 'Canal',
              cell: (q) => q.display_name || q.provider,
            },
            {
              key: 'action',
              header: 'Ação',
              cell: (q) => (
                <span className={`badge ${q.action === 'PAUSE' ? 'badge-amber' : 'badge-green'}`}>
                  {q.action === 'PAUSE' ? 'Pausar canal' : 'Reativar canal'}
                </span>
              ),
            },
            {
              key: 'reason',
              header: 'Motivo',
              cell: (q) => <span className="muted">{q.payload_json?.reason || '—'}</span>,
            },
            {
              key: 'status',
              header: 'Status',
              cell: (q) => (
                <span
                  className={`badge ${
                    q.status === 'DONE'
                      ? 'badge-green'
                      : q.status === 'FAILED'
                      ? 'badge-red'
                      : 'badge-blue'
                  }`}
                >
                  {q.status}
                </span>
              ),
            },
          ]}
        />
      </div>

      {externalData && (
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div className="flex-between" style={{ flexWrap: 'wrap', gap: 10 }}>
            <div>
              <h3 style={{ fontSize: '1.35rem' }}>
                Serviços externos gratuitos, CEP, notificações e imagens
              </h3>
              <p className="muted" style={{ margin: '4px 0 0' }}>
                Adaptadores desacoplados no backend com timeout, retry limitado, cache, circuit breaker e fallback manual. {externalData.mapsPolicy?.reason}
              </p>
            </div>
            <span className="badge badge-neutral">Janela {externalData.windowHours}h</span>
          </div>

          <div className="integration-grid">
            {[
              {
                key: 'postalCode',
                title: `CEP (${externalData.services?.postalCode?.provider || 'VIACEP'})`,
                data: externalData.services?.postalCode,
                extra: externalData.services?.postalCode?.termsSummary,
              },
              {
                key: 'location',
                title: `Municípios (${externalData.services?.location?.provider || 'IBGE'})`,
                data: externalData.services?.location,
                extra: externalData.services?.location?.termsSummary,
              },
              {
                key: 'email',
                title: `E-mail (${externalData.services?.email?.provider || 'RESEND'})`,
                data: externalData.services?.email,
                extra: externalData.services?.email?.quota
                  ? `Cota UTC: ${externalData.services.email.quota.dailyUsed}/${externalData.services.email.quota.dailyLimit} hoje · ${externalData.services.email.quota.monthlyUsed}/${externalData.services.email.quota.monthlyLimit} no mês`
                  : '',
              },
              {
                key: 'imageStorage',
                title: `Imagens (${externalData.services?.imageStorage?.activeProvider || 'LOCAL_PG'})`,
                data: externalData.services?.imageStorage,
                extra: externalData.services?.imageStorage?.fallbackLocalEnabled
                  ? 'Fallback automático para LOCAL_PG ativo'
                  : 'Sem fallback local automático',
              },
            ].map((card) => {
              const m = card.data?.metrics || {};
              const isOpen = card.data?.circuitState === 'OPEN';
              return (
                <div
                  key={card.key}
                  style={{
                    padding: 12,
                    borderRadius: 10,
                    border: '1px solid var(--border)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div className="flex-between" style={{ gap: 8 }}>
                    <strong>{card.title}</strong>
                    <span
                      className={`badge ${
                        isOpen
                          ? 'badge-red'
                          : card.data?.configured
                          ? 'badge-green'
                          : 'badge-amber'
                      }`}
                    >
                      {isOpen
                        ? 'Circuito aberto'
                        : card.data?.configured
                        ? 'Ativo'
                        : 'Não configurado'}
                    </span>
                  </div>
                  <div className="muted tabular" style={{ fontSize: '0.82rem' }}>
                    Chamadas: {m.totalCalls ?? 0} · Cache hit: {m.cacheHitRatePct ?? 0}% · Fallbacks:{' '}
                    {m.fallbacks ?? 0} · Falhas: {m.failures ?? 0}
                  </div>
                  {card.extra && (
                    <div className="muted" style={{ fontSize: '0.78rem' }}>
                      {card.extra}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <form
            onSubmit={handleSendTestEmail}
            className="flex-between"
            style={{
              gap: 10,
              flexWrap: 'wrap',
              paddingTop: 8,
              borderTop: '1px solid var(--border)',
            }}
          >
            <div className="flex-gap" style={{ flex: 1, minWidth: 220 }}>
              <input
                type="email"
                className="input"
                placeholder="E-mail destinatário para teste (padrão: seu usuário)"
                value={testEmailTo}
                onChange={(e) => setTestEmailTo(e.target.value)}
              />
              <button
                type="submit"
                className="btn btn-secondary btn-sm"
                disabled={sendingTestEmail}
              >
                {sendingTestEmail ? 'Enviando...' : 'Enviar e-mail de teste'}
              </button>
            </div>
            <span className="muted" style={{ fontSize: '0.78rem' }}>
              {externalData.services?.email?.configured
                ? 'Resend pronto para notificações transacionais.'
                : 'Defina RESEND_API_KEY e EMAIL_FROM no backend para disparar e-mails reais.'}
            </span>
          </form>

          <ResponsiveDataView
            items={externalData.recentLogs || []}
            keyExtractor={(log) => log.id}
            emptyTitle="Nenhuma chamada externa registrada"
            emptyDescription="Consultas de CEP, IBGE, envios de e-mail e uploads aparecerão aqui."
            columns={[
              {
                key: 'provider',
                header: 'Serviço',
                isTitle: true,
                cell: (log) => (
                  <div>
                    <strong>{log.provider}</strong>
                    <div className="muted">{log.operation}</div>
                  </div>
                ),
              },
              {
                key: 'status',
                header: 'Status',
                cell: (log) => (
                  <span
                    className={`badge ${
                      log.status === 'SUCCESS' || log.status === 'CACHE_HIT'
                        ? 'badge-green'
                        : log.status === 'FALLBACK' || log.status === 'SKIPPED_UNCONFIGURED'
                        ? 'badge-amber'
                        : 'badge-red'
                    }`}
                  >
                    {log.status}
                  </span>
                ),
              },
              {
                key: 'duration',
                header: 'Latência',
                cell: (log) => (
                  <span className="tabular muted">
                    {log.cache_hit ? 'Cache (0ms)' : `${log.duration_ms ?? 0}ms`}
                  </span>
                ),
              },
              {
                key: 'created_at',
                header: 'Quando',
                cell: (log) => formatDateTime(log.created_at),
              },
            ]}
          />
        </div>
      )}

      <div className="card">
        <h3 style={{ fontSize: '1.35rem', marginBottom: 12 }}>
          Eventos recentes recebidos (Webhook / Polling)
        </h3>
        <ResponsiveDataView
          items={recentEvents}
          keyExtractor={(ev) => ev.id}
          emptyTitle="Nenhum evento externo registrado"
          emptyDescription="Eventos recebidos via Webhook ou Polling aparecerão aqui para rastreabilidade."
          columns={[
            {
              key: 'event',
              header: 'Evento',
              isTitle: true,
              cell: (ev) => (
                <div>
                  <strong>{ev.event_type}</strong>
                  <div className="muted">{ev.provider}</div>
                </div>
              ),
            },
            {
              key: 'created_at',
              header: 'Recebido em',
              cell: (ev) => formatDateTime(ev.created_at),
            },
            {
              key: 'mode',
              header: 'Modo',
              cell: (ev) => <span className="badge badge-neutral">{ev.source_mode}</span>,
            },
            {
              key: 'external_id',
              header: 'Pedido externo',
              cell: (ev) => (
                <span className="muted tabular">{ev.external_order_id || ev.external_event_id}</span>
              ),
            },
            {
              key: 'processed',
              header: 'Processamento',
              cell: (ev) => (
                <span className={`badge ${ev.processed_at ? 'badge-green' : 'badge-amber'}`}>
                  {ev.processed_at ? 'Processado' : 'Pendente'}
                </span>
              ),
            },
          ]}
        />
      </div>
    </div>
  );
}
