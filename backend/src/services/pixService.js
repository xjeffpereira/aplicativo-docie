import QRCode from 'qrcode';

function stripAccents(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9 \-._@/+]/g, '')
    .trim();
}

function formatTlv(id, value) {
  const str = String(value);
  const len = String(str.length).padStart(2, '0');
  return `${id}${len}${str}`;
}

/**
 * CRC16-CCITT (polynomial 0x1021, initial value 0xFFFF) per Banco Central BR Code spec.
 */
export function computeCrc16(payload) {
  let crc = 0xffff;
  for (let i = 0; i < payload.length; i += 1) {
    crc ^= payload.charCodeAt(i) << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

/**
 * Normalize PIX key according to its type before embedding into EMV payload.
 */
export function normalizePixKey(rawKey, keyType = 'EMAIL') {
  const key = String(rawKey || '').trim();
  if (!key) return '';
  if (keyType === 'CPF' || keyType === 'CNPJ') {
    return key.replace(/\D/g, '');
  }
  if (keyType === 'TELEFONE') {
    const digits = key.replace(/\D/g, '');
    if (!digits) return '';
    return digits.startsWith('55') ? `+${digits}` : `+55${digits}`;
  }
  if (keyType === 'EMAIL') {
    return key.toLowerCase();
  }
  return key;
}

/**
 * Generate an official Banco Central BR Code (PIX Copia e Cola) payload.
 */
export function generatePixPayload({
  pixKey,
  keyType = 'EMAIL',
  merchantName = 'DOCIE CONFEITARIA',
  merchantCity = 'SAO PAULO',
  amount = 0,
  txid = '***',
  description = '',
}) {
  const cleanKey = normalizePixKey(pixKey, keyType);
  if (!cleanKey) {
    throw new Error('Chave PIX não configurada.');
  }

  const cleanName = (stripAccents(merchantName).toUpperCase() || 'LOJA').slice(0, 25);
  const cleanCity = (stripAccents(merchantCity).toUpperCase() || 'SAO PAULO').slice(0, 15);
  const cleanTxid =
    String(txid || '***')
      .replace(/[^A-Za-z0-9]/g, '')
      .slice(0, 25) || '***';
  const cleanDesc = stripAccents(description).slice(0, 40);

  // Merchant Account Information (Tag 26)
  let merchantAccount = formatTlv('00', 'br.gov.bcb.pix') + formatTlv('01', cleanKey);
  if (cleanDesc) {
    merchantAccount += formatTlv('02', cleanDesc);
  }

  const parts = [
    formatTlv('00', '01'), // Payload Format Indicator
    formatTlv('26', merchantAccount),
    formatTlv('52', '0000'), // Merchant Category Code
    formatTlv('53', '986'), // Currency BRL
  ];

  const numericAmount = Number(amount);
  if (Number.isFinite(numericAmount) && numericAmount > 0) {
    parts.push(formatTlv('54', numericAmount.toFixed(2)));
  }

  parts.push(
    formatTlv('58', 'BR'),
    formatTlv('59', cleanName),
    formatTlv('60', cleanCity),
    formatTlv('62', formatTlv('05', cleanTxid))
  );

  const withoutCrc = `${parts.join('')}6304`;
  const crc = computeCrc16(withoutCrc);
  return `${withoutCrc}${crc}`;
}

/**
 * Build deterministic PIX metadata and EMV payload synchronously (safe to run inside DB transactions).
 */
export function buildPixChargeSummary(params) {
  const payload = generatePixPayload(params);
  const cleanTxid =
    String(params.txid || '***')
      .replace(/[^A-Za-z0-9]/g, '')
      .slice(0, 25) || '***';

  return {
    payload,
    txid: cleanTxid,
    pixKey: normalizePixKey(params.pixKey, params.keyType),
    merchantName: (stripAccents(params.merchantName).toUpperCase() || 'LOJA').slice(0, 25),
    merchantCity: (stripAccents(params.merchantCity).toUpperCase() || 'SAO PAULO').slice(0, 15),
    amount: Number(params.amount || 0),
  };
}

/**
 * Render a PNG Data URL QR Code from an EMV PIX payload (CPU-bound; call outside DB locks).
 */
export async function renderPixQrCode(payload) {
  return QRCode.toDataURL(payload, {
    width: 260,
    margin: 2,
    errorCorrectionLevel: 'M',
  });
}

/**
 * Generate both PIX Copia e Cola string and PNG Data URL QR Code.
 */
export async function generatePixCharge(params) {
  const summary = buildPixChargeSummary(params);
  const qrCodeDataUrl = await renderPixQrCode(summary.payload);
  return {
    ...summary,
    qrCodeDataUrl,
  };
}

/**
 * Load store PIX settings from PostgreSQL (with safe fallback).
 */
export async function getStorePixSettings(db, tenantId = 1) {
  const { rows } = await db.query(
    `SELECT * FROM store_settings WHERE tenant_id = $1 LIMIT 1`,
    [tenantId]
  );
  if (rows.length > 0) return rows[0];
  return {
    id: 1,
    tenant_id: tenantId,
    store_name: 'Dociê Confeitaria',
    pix_enabled: true,
    pix_key_type: 'EMAIL',
    pix_key: 'pix@docie.com.br',
    pix_merchant_name: 'DOCIE CONFEITARIA',
    pix_merchant_city: 'SAO PAULO',
  };
}
