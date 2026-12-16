import { applyPercentDecimal, roundMoney } from '../utils/decimal.js';

/**
 * Validate a coupon code against a subtotal and calculate discount amount.
 */
export async function validateAndCalculateCoupon(db, rawCode, subtotal, tenantId = 1) {
  const code = (rawCode || '').trim().toUpperCase();
  if (!code) {
    return { valid: false, error: 'Informe um código de cupom.' };
  }

  const { rows } = await db.query(
    `SELECT * FROM coupons WHERE UPPER(code) = $1 AND tenant_id = $2 LIMIT 1`,
    [code, tenantId]
  );

  if (rows.length === 0) {
    return { valid: false, error: 'Cupom não encontrado.' };
  }

  const coupon = rows[0];

  if (!coupon.active) {
    return { valid: false, error: 'Este cupom está inativo.' };
  }

  if (coupon.expires_at && new Date(coupon.expires_at).getTime() < Date.now()) {
    return { valid: false, error: 'Este cupom expirou.' };
  }

  if (coupon.max_uses !== null && coupon.used_count >= coupon.max_uses) {
    return { valid: false, error: 'Este cupom atingiu o limite máximo de usos.' };
  }

  const minOrder = Number(coupon.min_order_value || 0);
  if (subtotal < minOrder) {
    return {
      valid: false,
      error: `Pedido mínimo de R$ ${minOrder.toFixed(2).replace('.', ',')} para usar este cupom.`,
    };
  }

  let discountAmount = 0;
  if (coupon.discount_type === 'PERCENT') {
    discountAmount = applyPercentDecimal(subtotal, coupon.discount_value);
    if (coupon.max_discount_value !== null && Number(coupon.max_discount_value) > 0) {
      discountAmount = Math.min(discountAmount, roundCurrency(coupon.max_discount_value));
    }
  } else {
    discountAmount = roundCurrency(coupon.discount_value);
  }

  discountAmount = Math.min(roundCurrency(discountAmount), roundCurrency(subtotal));

  return {
    valid: true,
    coupon,
    discountAmount,
  };
}

export function roundCurrency(value) {
  return roundMoney(value);
}
