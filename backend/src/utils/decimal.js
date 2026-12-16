/**
 * Exact fixed-scale decimal arithmetic using BigInt.
 * Prevents IEEE-754 floating-point drift in financial, cost, and stock math.
 */

const POW10_CACHE = new Map();

function pow10(scale) {
  if (!POW10_CACHE.has(scale)) {
    POW10_CACHE.set(scale, 10n ** BigInt(scale));
  }
  return POW10_CACHE.get(scale);
}

/**
 * Divide numerator by denominator using half-up rounding away from zero.
 */
function divRoundHalfUp(numerator, denominator) {
  if (denominator === 0n) {
    throw new Error('Divisão por zero em cálculo decimal.');
  }
  const neg = (numerator < 0n) !== (denominator < 0n);
  const absNum = numerator < 0n ? -numerator : numerator;
  const absDen = denominator < 0n ? -denominator : denominator;
  const q = absNum / absDen;
  const r = absNum % absDen;
  const rounded = r * 2n >= absDen ? q + 1n : q;
  return neg && rounded !== 0n ? -rounded : rounded;
}

/**
 * Parse a numeric/string input into a BigInt scaled by 10^scale (half-up).
 */
export function parseDecimalScaled(value, scale = 2) {
  if (value === null || value === undefined || value === '') return 0n;
  if (typeof value === 'bigint') {
    return value * pow10(scale);
  }

  let str;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error('Valor decimal inválido.');
    }
    str = value.toString();
  } else {
    str = String(value).trim().replace(',', '.');
  }

  if (!str) return 0n;

  // Handle scientific notation safely if present from JS numbers
  if (/[eE]/.test(str)) {
    const num = Number(str);
    if (!Number.isFinite(num)) {
      throw new Error('Valor decimal inválido.');
    }
    str = num.toFixed(Math.min(Math.max(scale + 4, 8), 12));
  }

  const match = str.match(/^([+-])?(\d+)(?:\.(\d+))?$/);
  if (!match) {
    throw new Error(`Valor decimal inválido: "${value}".`);
  }

  const sign = match[1] === '-' ? -1n : 1n;
  const intPart = match[2];
  const fracPart = match[3] || '';

  if (intPart.length > 10 || BigInt(intPart) > 9999999999n) {
    const err = new Error('Valor numérico excede o limite suportado.');
    err.status = 400;
    err.code = 'VALIDATION_ERROR';
    throw err;
  }

  let result;
  if (fracPart.length <= scale) {
    const padded = fracPart.padEnd(scale, '0');
    result = BigInt(intPart + padded);
  } else {
    const kept = fracPart.slice(0, scale);
    const nextDigit = Number(fracPart[scale]);
    result = BigInt(intPart + kept);
    if (nextDigit >= 5) {
      result += 1n;
    }
  }

  return sign * result;
}

export function scaledToNumber(scaled, scale = 2) {
  const factor = Number(pow10(scale));
  return Number(scaled) / factor;
}

export function formatScaled(scaled, scale = 2) {
  const neg = scaled < 0n;
  const abs = neg ? -scaled : scaled;
  const str = abs.toString().padStart(scale + 1, '0');
  if (scale === 0) return `${neg ? '-' : ''}${str}`;
  const intPart = str.slice(0, -scale);
  const fracPart = str.slice(-scale);
  return `${neg ? '-' : ''}${intPart}.${fracPart}`;
}

export function roundMoney(value) {
  const num = Number(value);
  if (!Number.isFinite(num) && typeof value !== 'string') return 0;
  try {
    return scaledToNumber(parseDecimalScaled(value, 2), 2);
  } catch {
    return 0;
  }
}

export function roundQuantity(value, decimals = 3) {
  return scaledToNumber(parseDecimalScaled(value, decimals), decimals);
}

export function addMoney(a, b) {
  return scaledToNumber(parseDecimalScaled(a, 2) + parseDecimalScaled(b, 2), 2);
}

export function subMoney(a, b) {
  return scaledToNumber(parseDecimalScaled(a, 2) - parseDecimalScaled(b, 2), 2);
}

export function addQuantity(a, b, decimals = 3) {
  return scaledToNumber(parseDecimalScaled(a, decimals) + parseDecimalScaled(b, decimals), decimals);
}

/**
 * Multiply two quantities parsed at scale 4 and round half-up to the requested decimal places.
 */
export function mulQuantity(a, b, decimals = 3) {
  const scaledA = parseDecimalScaled(a, 4);
  const scaledB = parseDecimalScaled(b, 4);
  const product = scaledA * scaledB; // scale = 8
  const rounded =
    decimals <= 8
      ? divRoundHalfUp(product, pow10(8 - decimals))
      : product * pow10(decimals - 8);
  return scaledToNumber(rounded, decimals);
}

/**
 * Multiply unit_cost (scale 2) by quantity_required (scale 4) and round half-up to cents.
 */
export function mulMoneyByQty(unitCost, quantity) {
  const costCents = parseDecimalScaled(unitCost, 2);
  const qtyScaled = parseDecimalScaled(quantity, 4);
  const cents = divRoundHalfUp(costCents * qtyScaled, 10000n);
  return scaledToNumber(cents, 2);
}

/**
 * Sum exact recipe cost from ingredients [{ quantity_required, unit_cost | stock_unit_cost }].
 */
export function sumRecipeCost(ingredients = []) {
  let totalMicro = 0n; // scale = 6 (cents * 10000)
  for (const ing of ingredients) {
    const qty = parseDecimalScaled(ing.quantity_required ?? ing.quantityRequired ?? 0, 4);
    const unitCost = parseDecimalScaled(ing.unit_cost ?? ing.stock_unit_cost ?? 0, 2);
    totalMicro += qty * unitCost;
  }
  const cents = divRoundHalfUp(totalMicro, 10000n);
  return scaledToNumber(cents, 2);
}

/**
 * Suggested price = cost / (1 - margin / 100), clamped margin in [5, 90].
 */
export function calculateSuggestedPriceDecimal(cost, targetMarginPct = 60) {
  const costCents = parseDecimalScaled(cost, 2);
  if (costCents <= 0n) return 0;
  const rawMargin = Number(targetMarginPct);
  const clampedMargin = Math.min(Math.max(Number.isFinite(rawMargin) ? rawMargin : 60, 5), 90);
  const marginBps = parseDecimalScaled(clampedMargin, 2); // 60.00% -> 6000
  const denominator = 10000n - marginBps; // (100 - margin) * 100
  const suggestedCents = divRoundHalfUp(costCents * 10000n, denominator);
  return scaledToNumber(suggestedCents, 2);
}

/**
 * Profit margin % = ((salePrice - cost) / salePrice) * 100, with 2 decimal precision.
 */
export function calculateMarginPctDecimal(salePrice, cost) {
  const saleCents = parseDecimalScaled(salePrice, 2);
  if (saleCents <= 0n) return 0;
  const costCents = parseDecimalScaled(cost, 2);
  const profitCents = saleCents - costCents;
  const pctScaled = divRoundHalfUp(profitCents * 10000n, saleCents);
  return scaledToNumber(pctScaled, 2);
}

/**
 * Percentage difference = (diff / base) * 100, rounded half-up to 2 decimal places.
 */
export function calculatePercentDiffDecimal(diff, base) {
  const baseCents = parseDecimalScaled(base, 2);
  if (baseCents <= 0n) return 0;
  const diffCents = parseDecimalScaled(diff, 2);
  const pctScaled = divRoundHalfUp(diffCents * 10000n, baseCents);
  return scaledToNumber(pctScaled, 2);
}

/**
 * Apply percentage = amount * (pct / 100), rounded half-up to cents.
 */
export function applyPercentDecimal(amount, pct) {
  const amountCents = parseDecimalScaled(amount, 2);
  const pctBps = parseDecimalScaled(pct, 2);
  const cents = divRoundHalfUp(amountCents * pctBps, 10000n);
  return scaledToNumber(cents, 2);
}
