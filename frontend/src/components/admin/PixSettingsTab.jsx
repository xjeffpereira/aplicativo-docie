import React, { useEffect, useState } from 'react';
import { api } from '../../api/client.js';
import { QrCodeIcon } from '../Icons.jsx';
import { PixPaymentCard } from '../PixPaymentCard.jsx';

export function PixSettingsTab({ showToast }) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savingGateway, setSavingGateway] = useState(false);
  const [preview, setPreview] = useState(null);
  const [testAmount, setTestAmount] = useState('25.00');
  const [gatewayStatus, setGatewayStatus] = useState({
    credentialsConfigured: false,
    webhookSecretConfigured: false,
  });
  const [gatewayForm, setGatewayForm] = useState({
    enabled: false,
    sandboxMode: true,
    pixEnabled: true,
    cardEnabled: true,
    checkoutExpirationMinutes: 30,
    feeConfig: {
      pixPct: 0.99,
      creditCardPct: 4.98,
      debitCardPct: 1.99,
      fixedFee: 0,
      settlementDaysPix: 0,
      settlementDaysCard: 14,
      notes: '',
    },
  });

  const [form, setForm] = useState({
    storeName: 'Dociê Confeitaria',
    pixEnabled: true,
    pixKeyType: 'EMAIL',
    pixKey: '',
    pixMerchantName: 'DOCIE CONFEITARIA',
    pixMerchantCity: 'SAO PAULO',
  });

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        setLoading(true);
        const [pixRes, gwRes] = await Promise.all([
          api.getPixSettings(),
          api.getPaymentSettings().catch(() => null),
        ]);
        if (!active) return;
        const s = pixRes.settings;
        setForm({
          storeName: s.store_name || 'Dociê Confeitaria',
          pixEnabled: Boolean(s.pix_enabled),
          pixKeyType: s.pix_key_type || 'EMAIL',
          pixKey: s.pix_key || '',
          pixMerchantName: s.pix_merchant_name || 'DOCIE CONFEITARIA',
          pixMerchantCity: s.pix_merchant_city || 'SAO PAULO',
        });
        setPreview(pixRes.preview || null);

        if (gwRes?.paymentConfig) {
          const pc = gwRes.paymentConfig;
          setGatewayStatus({
            credentialsConfigured: Boolean(pc.credentialsConfigured),
            webhookSecretConfigured: Boolean(pc.webhookSecretConfigured),
          });
          setGatewayForm({
            enabled: Boolean(pc.enabled),
            sandboxMode: Boolean(pc.sandboxMode),
            pixEnabled: Boolean(pc.pixEnabled),
            cardEnabled: Boolean(pc.cardEnabled),
            checkoutExpirationMinutes: Number(pc.checkoutExpirationMinutes || 30),
            feeConfig: {
              pixPct: pc.feeConfig?.pixPct ?? 0.99,
              creditCardPct: pc.feeConfig?.creditCardPct ?? 4.98,
              debitCardPct: pc.feeConfig?.debitCardPct ?? 1.99,
              fixedFee: pc.feeConfig?.fixedFee ?? 0,
              settlementDaysPix: pc.feeConfig?.settlementDaysPix ?? 0,
              settlementDaysCard: pc.feeConfig?.settlementDaysCard ?? 14,
              notes: pc.feeConfig?.notes || '',
            },
          });
        }
      } catch (err) {
        if (active) showToast(err.message, 'error');
      } finally {
        if (active) setLoading(false);
      }
    }
    load();
    return () => {
      active = false;
    };
  }, []);

  async function handleSaveGateway(e) {
    e.preventDefault();
    try {
      setSavingGateway(true);
      const res = await api.updatePaymentSettings({
        provider: 'MERCADO_PAGO',
        enabled: gatewayForm.enabled,
        sandboxMode: gatewayForm.sandboxMode,
        pixEnabled: gatewayForm.pixEnabled,
        cardEnabled: gatewayForm.cardEnabled,
        checkoutExpirationMinutes: Number(gatewayForm.checkoutExpirationMinutes) || 30,
        feeConfig: {
          pixPct: Number(gatewayForm.feeConfig.pixPct),
          creditCardPct: Number(gatewayForm.feeConfig.creditCardPct),
          debitCardPct: Number(gatewayForm.feeConfig.debitCardPct),
          fixedFee: Number(gatewayForm.feeConfig.fixedFee),
          settlementDaysPix: Number(gatewayForm.feeConfig.settlementDaysPix),
          settlementDaysCard: Number(gatewayForm.feeConfig.settlementDaysCard),
          notes: gatewayForm.feeConfig.notes,
        },
      });
      if (res?.paymentConfig) {
        setGatewayStatus({
          credentialsConfigured: Boolean(res.paymentConfig.credentialsConfigured),
          webhookSecretConfigured: Boolean(res.paymentConfig.webhookSecretConfigured),
        });
      }
      showToast('Configurações do Mercado Pago (Checkout Pro) salvas.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setSavingGateway(false);
    }
  }

  async function handleSave(e) {
    e.preventDefault();
    try {
      setSaving(true);
      const res = await api.updatePixSettings(form);
      setPreview(res.preview || null);
      showToast('Configurações de PIX salvas. Os pedidos PIX já gerarão QR Code automaticamente.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleGeneratePreview() {
    try {
      const res = await api.previewPix({
        pixKey: form.pixKey,
        pixKeyType: form.pixKeyType,
        pixMerchantName: form.pixMerchantName,
        pixMerchantCity: form.pixMerchantCity,
        amount: Number(testAmount) || 25,
      });
      setPreview(res.preview);
      showToast('Prévia do QR Code PIX atualizada.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  if (loading) {
    return <div className="card">Carregando configurações de PIX...</div>;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <form onSubmit={handleSave} className="card">
        <div className="flex-between" style={{ marginBottom: 14 }}>
          <div>
            <h2 className="flex-gap" style={{ fontSize: '1.6rem' }}>
              <QrCodeIcon size={20} />
              <span>Integração automática de chave PIX</span>
            </h2>
            <p className="muted" style={{ margin: '4px 0 0' }}>
              Configure a chave PIX da loja. Quando o cliente escolher <strong>PIX</strong>, o sistema gera automaticamente o <strong>QR Code</strong> e o <strong>PIX Copia e Cola</strong> no padrão oficial do Banco Central com o valor exato do pedido.
            </p>
          </div>
        </div>

        <div className="form-grid">
          <div className="field">
            <label>Tipo de chave PIX *</label>
            <select
              className="input"
              value={form.pixKeyType}
              onChange={(e) => setForm({ ...form, pixKeyType: e.target.value })}
            >
              <option value="CPF">CPF</option>
              <option value="CNPJ">CNPJ</option>
              <option value="EMAIL">E-mail</option>
              <option value="TELEFONE">Telefone (celular)</option>
              <option value="ALEATORIA">Chave aleatória (EVP)</option>
            </select>
          </div>

          <div className="field">
            <label>Chave PIX *</label>
            <input
              className="input"
              required={form.pixEnabled}
              value={form.pixKey}
              onChange={(e) => setForm({ ...form, pixKey: e.target.value })}
              placeholder={
                form.pixKeyType === 'TELEFONE'
                  ? '(11) 99999-9999'
                  : form.pixKeyType === 'CPF'
                  ? '000.000.000-00'
                  : form.pixKeyType === 'CNPJ'
                  ? '00.000.000/0001-00'
                  : form.pixKeyType === 'EMAIL'
                  ? 'pix@sualoja.com.br'
                  : 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx'
              }
            />
          </div>

          <div className="field">
            <label>Nome do recebedor (máx. 25 caracteres) *</label>
            <input
              className="input"
              maxLength={25}
              required
              value={form.pixMerchantName}
              onChange={(e) => setForm({ ...form, pixMerchantName: e.target.value })}
              placeholder="DOCIE CONFEITARIA"
            />
          </div>

          <div className="field">
            <label>Cidade do recebedor (máx. 15 caracteres) *</label>
            <input
              className="input"
              maxLength={15}
              required
              value={form.pixMerchantCity}
              onChange={(e) => setForm({ ...form, pixMerchantCity: e.target.value })}
              placeholder="SAO PAULO"
            />
          </div>
        </div>

        <div className="flex-between" style={{ marginTop: 16 }}>
          <label className="flex-gap" style={{ cursor: 'pointer', fontSize: '0.88rem' }}>
            <input
              type="checkbox"
              checked={form.pixEnabled}
              onChange={(e) => setForm({ ...form, pixEnabled: e.target.checked })}
            />
            Gerar QR Code e PIX Copia e Cola automaticamente nos pedidos PIX
          </label>

          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? 'Salvando...' : 'Salvar chave PIX'}
          </button>
        </div>
      </form>

      <div className="card">
        <div className="flex-between">
          <div>
            <h3 style={{ fontSize: '1.35rem' }}>Testar geração automática de PIX</h3>
            <p className="muted" style={{ margin: '4px 0 0' }}>
              Simule um valor e escaneie com o aplicativo do seu banco para validar sua chave.
            </p>
          </div>
          <div className="flex-gap">
            <input
              type="number"
              step="0.01"
              min="0.01"
              aria-label="Valor de teste para prévia PIX"
              className="input"
              style={{ width: 120 }}
              value={testAmount}
              onChange={(e) => setTestAmount(e.target.value)}
            />
            <button type="button" className="btn btn-secondary" onClick={handleGeneratePreview}>
              Gerar prévia
            </button>
          </div>
        </div>

        {preview && (
          <PixPaymentCard
            pix={preview}
            title="Prévia de cobrança PIX"
            showToast={showToast}
          />
        )}
      </div>

      <form onSubmit={handleSaveGateway} className="card">
        <div className="flex-between" style={{ marginBottom: 14, flexWrap: 'wrap', gap: 10 }}>
          <div>
            <h3 style={{ fontSize: '1.35rem' }}>Gateway Online — Mercado Pago (Checkout Pro)</h3>
            <p className="muted" style={{ margin: '4px 0 0' }}>
              As credenciais (`MP_ACCESS_TOKEN` e `MP_WEBHOOK_SECRET`) ficam exclusivamente no backend. Tarifas e prazos abaixo são configuráveis por contrato.
            </p>
          </div>
          <div className="flex-gap" style={{ flexWrap: 'wrap' }}>
            <span className={`badge ${gatewayStatus.credentialsConfigured ? 'badge-green' : 'badge-amber'}`}>
              {gatewayStatus.credentialsConfigured ? 'Access Token configurado' : 'Access Token pendente (.env)'}
            </span>
            <span className={`badge ${gatewayStatus.webhookSecretConfigured ? 'badge-green' : 'badge-amber'}`}>
              {gatewayStatus.webhookSecretConfigured ? 'Webhook Secret configurado' : 'Webhook Secret pendente'}
            </span>
          </div>
        </div>

        <div className="form-grid">
          <div className="field">
            <label className="flex-gap" style={{ cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={gatewayForm.enabled}
                onChange={(e) => setGatewayForm({ ...gatewayForm, enabled: e.target.checked })}
              />
              <span>Habilitar Checkout Pro no cardápio</span>
            </label>
          </div>
          <div className="field">
            <label className="flex-gap" style={{ cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={gatewayForm.sandboxMode}
                onChange={(e) => setGatewayForm({ ...gatewayForm, sandboxMode: e.target.checked })}
              />
              <span>Modo Sandbox (ambiente de testes)</span>
            </label>
          </div>
          <div className="field">
            <label className="flex-gap" style={{ cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={gatewayForm.pixEnabled}
                onChange={(e) => setGatewayForm({ ...gatewayForm, pixEnabled: e.target.checked })}
              />
              <span>Aceitar PIX no Checkout Pro</span>
            </label>
          </div>
          <div className="field">
            <label className="flex-gap" style={{ cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={gatewayForm.cardEnabled}
                onChange={(e) => setGatewayForm({ ...gatewayForm, cardEnabled: e.target.checked })}
              />
              <span>Aceitar Cartão no Checkout Pro</span>
            </label>
          </div>
          <div className="field">
            <label>Expiração da sessão (minutos)</label>
            <input
              type="number"
              min="5"
              max="1440"
              className="input"
              value={gatewayForm.checkoutExpirationMinutes}
              onChange={(e) =>
                setGatewayForm({ ...gatewayForm, checkoutExpirationMinutes: e.target.value })
              }
            />
          </div>
          <div className="field">
            <label>Tarifa PIX configurada (%)</label>
            <input
              type="number"
              step="0.01"
              min="0"
              max="100"
              className="input"
              value={gatewayForm.feeConfig.pixPct}
              onChange={(e) =>
                setGatewayForm({
                  ...gatewayForm,
                  feeConfig: { ...gatewayForm.feeConfig, pixPct: e.target.value },
                })
              }
            />
          </div>
          <div className="field">
            <label>Tarifa Crédito configurada (%)</label>
            <input
              type="number"
              step="0.01"
              min="0"
              max="100"
              className="input"
              value={gatewayForm.feeConfig.creditCardPct}
              onChange={(e) =>
                setGatewayForm({
                  ...gatewayForm,
                  feeConfig: { ...gatewayForm.feeConfig, creditCardPct: e.target.value },
                })
              }
            />
          </div>
          <div className="field">
            <label>Tarifa Débito configurada (%)</label>
            <input
              type="number"
              step="0.01"
              min="0"
              max="100"
              className="input"
              value={gatewayForm.feeConfig.debitCardPct}
              onChange={(e) =>
                setGatewayForm({
                  ...gatewayForm,
                  feeConfig: { ...gatewayForm.feeConfig, debitCardPct: e.target.value },
                })
              }
            />
          </div>
          <div className="field">
            <label>Taxa fixa por transação (R$)</label>
            <input
              type="number"
              step="0.01"
              min="0"
              max="1000"
              className="input"
              value={gatewayForm.feeConfig.fixedFee}
              onChange={(e) =>
                setGatewayForm({
                  ...gatewayForm,
                  feeConfig: { ...gatewayForm.feeConfig, fixedFee: e.target.value },
                })
              }
            />
          </div>
          <div className="field">
            <label>Prazo liquidação PIX / Cartão (dias)</label>
            <div className="flex-gap">
              <input
                type="number"
                min="0"
                max="365"
                aria-label="Dias liquidação PIX"
                className="input"
                value={gatewayForm.feeConfig.settlementDaysPix}
                onChange={(e) =>
                  setGatewayForm({
                    ...gatewayForm,
                    feeConfig: { ...gatewayForm.feeConfig, settlementDaysPix: e.target.value },
                  })
                }
              />
              <input
                type="number"
                min="0"
                max="365"
                aria-label="Dias liquidação Cartão"
                className="input"
                value={gatewayForm.feeConfig.settlementDaysCard}
                onChange={(e) =>
                  setGatewayForm({
                    ...gatewayForm,
                    feeConfig: { ...gatewayForm.feeConfig, settlementDaysCard: e.target.value },
                  })
                }
              />
            </div>
          </div>
        </div>

        <div className="field" style={{ marginTop: 10 }}>
          <label>Observações sobre tarifas e liquidação</label>
          <input
            className="input"
            maxLength={240}
            value={gatewayForm.feeConfig.notes}
            onChange={(e) =>
              setGatewayForm({
                ...gatewayForm,
                feeConfig: { ...gatewayForm.feeConfig, notes: e.target.value },
              })
            }
          />
        </div>

        <div style={{ marginTop: 16, display: 'flex', justifyContent: 'flex-end' }}>
          <button type="submit" className="btn btn-primary" disabled={savingGateway}>
            {savingGateway ? 'Salvando...' : 'Salvar configurações do gateway'}
          </button>
        </div>
      </form>
    </div>
  );
}
