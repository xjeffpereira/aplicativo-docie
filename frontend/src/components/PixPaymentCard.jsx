import React, { useEffect, useRef, useState } from 'react';
import { formatBRL } from '../utils/format.js';
import { CheckIcon, CopyIcon } from './Icons.jsx';

export function PixPaymentCard({
  pix,
  title = 'Pague com PIX',
  compact = false,
  showKey = true,
  showToast,
}) {
  const [copiedPayload, setCopiedPayload] = useState(false);
  const [copiedKey, setCopiedKey] = useState(false);
  const timersRef = useRef([]);

  useEffect(() => {
    return () => {
      for (const id of timersRef.current) {
        window.clearTimeout(id);
      }
      timersRef.current = [];
    };
  }, []);

  if (!pix?.payload) return null;

  async function copyText(text, onDone, successMsg) {
    try {
      await navigator.clipboard.writeText(text);
      onDone(true);
      if (showToast) showToast(successMsg, 'success');
      const id = window.setTimeout(() => onDone(false), 3000);
      timersRef.current.push(id);
    } catch {
      if (showToast) showToast('Selecione e copie o código manualmente.', 'info');
    }
  }

  return (
    <div className={`pix-card ${compact ? 'pix-card-compact' : ''}`}>
      <div className="pix-qr-box">
        {pix.qrCodeDataUrl && (
          <img
            src={pix.qrCodeDataUrl}
            alt="QR Code PIX"
            className="pix-qr-img"
          />
        )}
        <div className="muted" style={{ marginTop: 6, fontSize: '0.78rem' }}>
          Escaneie com o aplicativo do seu banco
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 }}>
        <div>
          <span className="badge badge-green">PIX gerado automaticamente</span>
          <h3 style={{ marginTop: 8, fontSize: compact ? '1.1rem' : '1.25rem' }}>{title}</h3>
          <div className="pix-amount">{formatBRL(pix.amount)}</div>
          <div className="muted" style={{ fontSize: '0.82rem', display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <span>
              Recebedor: <strong>{pix.merchantName}</strong>
            </span>
            {pix.txid && pix.txid !== 'SACOLA' && (
              <span>ID {pix.txid}</span>
            )}
          </div>
        </div>

        {showKey && pix.pixKey && (
          <div className="pix-key-box">
            <div style={{ minWidth: 0 }}>
              <div className="pix-key-label">Chave PIX</div>
              <div className="pix-key-value">{pix.pixKey}</div>
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => copyText(pix.pixKey, setCopiedKey, 'Chave PIX copiada!')}
            >
              {copiedKey ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
              {copiedKey ? 'Copiada' : 'Copiar chave'}
            </button>
          </div>
        )}

        <div className="field">
          <label>PIX Copia e Cola</label>
          <textarea
            readOnly
            rows={compact ? 2 : 3}
            className="input pix-payload-input"
            value={pix.payload}
            onFocus={(e) => e.target.select()}
          />
        </div>

        <button
          type="button"
          className="btn btn-success btn-sm"
          onClick={() => copyText(pix.payload, setCopiedPayload, 'Código PIX Copia e Cola copiado!')}
        >
          {copiedPayload ? <CheckIcon size={15} /> : <CopyIcon size={15} />}
          {copiedPayload ? 'Código PIX copiado' : 'Copiar código PIX'}
        </button>
      </div>
    </div>
  );
}
