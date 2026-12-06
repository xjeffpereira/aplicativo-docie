import React, { useEffect, useState } from 'react';
import { api } from '../../api/client.js';
import { QrCodeIcon } from '../Icons.jsx';
import { PixPaymentCard } from '../PixPaymentCard.jsx';

export function PixSettingsTab({ showToast }) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState(null);
  const [testAmount, setTestAmount] = useState('25.00');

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
        const res = await api.getPixSettings();
        if (!active) return;
        const s = res.settings;
        setForm({
          storeName: s.store_name || 'Dociê Confeitaria',
          pixEnabled: Boolean(s.pix_enabled),
          pixKeyType: s.pix_key_type || 'EMAIL',
          pixKey: s.pix_key || '',
          pixMerchantName: s.pix_merchant_name || 'DOCIE CONFEITARIA',
          pixMerchantCity: s.pix_merchant_city || 'SAO PAULO',
        });
        setPreview(res.preview || null);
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
    </div>
  );
}
