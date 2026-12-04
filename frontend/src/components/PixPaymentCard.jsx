import React, { useState } from 'react';
import { formatBRL } from '../utils/format.js';

export function PixPaymentCard({
  pix,
  title = 'Pague com PIX',
  compact = false,
  showKey = true,
  showToast,
}) {
  const [copiedPayload, setCopiedPayload] = useState(false);
  const [copiedKey, setCopiedKey] = useState(false);

  if (!pix?.payload) return null;

  async function copyText(text, onDone, successMsg) {
    try {
      await navigator.clipboard.writeText(text);
      onDone(true);
      if (showToast) showToast(successMsg, 'success');
      window.setTimeout(() => onDone(false), 3000);
    } catch {
      if (showToast) showToast('Selecione e copie o texto manualmente.', 'info');
    }
  }

  return (
    <div
      style={{
        marginTop: compact ? 8 : 16,
        padding: compact ? 14 : 18,
        borderRadius: 14,
        border: '1.5px solid #16a34a',
        background: compact ? '#f0fdf4' : '#ffffff',
        display: 'grid',
        gridTemplateColumns: compact ? '1fr' : 'repeat(auto-fit, minmax(220px, 1fr))',
        gap: compact ? 12 : 18,
        alignItems: 'center',
      }}
    >
      <div style={{ textAlign: 'center' }}>
        {pix.qrCodeDataUrl && (
          <img
            src={pix.qrCodeDataUrl}
            alt="QR Code PIX"
            style={{
              width: compact ? 168 : 210,
              height: compact ? 168 : 210,
              borderRadius: 12,
              border: '1px solid var(--border)',
              background: '#fff',
            }}
          />
        )}
        <div className="muted" style={{ marginTop: 4, fontSize: '0.78rem' }}>
          Escaneie com o app do seu banco
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 }}>
        <div>
          <span className="badge badge-green">⚡ PIX Gerado Automaticamente</span>
          <h3 style={{ marginTop: 6, fontSize: compact ? '0.96rem' : '1.1rem' }}>{title}</h3>
          <div
            style={{
              fontSize: compact ? '1.18rem' : '1.35rem',
              fontWeight: 800,
              color: 'var(--green)',
              marginTop: 2,
            }}
          >
            {formatBRL(pix.amount)}
          </div>
          <div className="muted" style={{ fontSize: '0.8rem' }}>
            Recebedor: <strong>{pix.merchantName}</strong>
            {pix.txid && pix.txid !== 'SACOLA' ? ` • ID: ${pix.txid}` : ''}
          </div>
        </div>

        {showKey && pix.pixKey && (
          <div
            style={{
              background: '#f0fdf4',
              border: '1px dashed #16a34a',
              borderRadius: 10,
              padding: '8px 10px',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 8,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--green)' }}>
                CHAVE PIX
              </div>
              <div
                style={{
                  fontWeight: 700,
                  fontSize: '0.9rem',
                  fontFamily: 'monospace',
                  wordBreak: 'break-all',
                }}
              >
                {pix.pixKey}
              </div>
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => copyText(pix.pixKey, setCopiedKey, 'Chave PIX copiada!')}
            >
              {copiedKey ? '✓ Copiada' : 'Copiar Chave'}
            </button>
          </div>
        )}

        <div className="field">
          <label>PIX Copia e Cola</label>
          <textarea
            readOnly
            rows={compact ? 2 : 3}
            className="input"
            style={{ fontSize: '0.76rem', fontFamily: 'monospace', wordBreak: 'break-all' }}
            value={pix.payload}
            onFocus={(e) => e.target.select()}
          />
        </div>

        <button
          type="button"
          className="btn btn-success btn-sm"
          onClick={() => copyText(pix.payload, setCopiedPayload, 'Código PIX Copia e Cola copiado!')}
        >
          {copiedPayload ? '✓ Código PIX Copiado!' : '📋 Copiar Código PIX'}
        </button>
      </div>
    </div>
  );
}
