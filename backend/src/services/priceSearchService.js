import { roundCurrency } from './couponService.js';
import { generateSuggestionsForStockChange } from './pricingSuggestionService.js';

export const MARKETPLACE_META = {
  mercadolivre: {
    id: 'mercadolivre',
    label: 'Mercado Livre',
    buildSearchUrl: (q) => `https://lista.mercadolivre.com.br/${encodeURIComponent(q.trim().replace(/\s+/g, '-'))}`,
  },
  shopee: {
    id: 'shopee',
    label: 'Shopee',
    buildSearchUrl: (q) => `https://shopee.com.br/search?keyword=${encodeURIComponent(q.trim())}`,
  },
  amazon: {
    id: 'amazon',
    label: 'Amazon',
    buildSearchUrl: (q) => `https://www.amazon.com.br/s?k=${encodeURIComponent(q.trim())}`,
  },
};

export const DEFAULT_MARKETPLACES = ['mercadolivre', 'shopee', 'amazon'];

const STOPWORDS = new Set([
  'de', 'da', 'do', 'das', 'dos', 'com', 'sem', 'para', 'por', 'em', 'no', 'na', 'kit', 'pack', 'un', 'unidade', 'unidades',
]);

const NON_PRICE_CONTEXT_RE =
  /(?:\b\d{1,2}\s*x\b|parcela|juros|frete|envio|entrega|cupom|economize|desconto|\boff\b|cashback|a\s+partir|acima\s+de)/i;

function isPrivateOrLocalHostname(rawHost) {
  const host = String(rawHost || '')
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }
  if (host === '::1' || host === '::' || /^fe80:/i.test(host) || /^f[cd][0-9a-f]{2}:/i.test(host)) {
    return true;
  }
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    const [, a, b, c, d] = ipv4Match.map(Number);
    if ([a, b, c, d].some((oct) => oct < 0 || oct > 255)) return true;
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

/**
 * Valida URL externa do fornecedor contra SSRF (exige HTTPS público, sem credenciais ou IPs privados).
 */
export function validateNetworkSourceUrl(rawUrl) {
  if (rawUrl === undefined || rawUrl === null) return null;
  const trimmed = String(rawUrl).trim();
  if (!trimmed) return null;

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    const err = new Error('URL do fornecedor inválida.');
    err.status = 400;
    err.code = 'VALIDATION_ERROR';
    throw err;
  }

  if (parsed.protocol !== 'https:') {
    const err = new Error('URL do fornecedor deve utilizar HTTPS.');
    err.status = 400;
    err.code = 'VALIDATION_ERROR';
    throw err;
  }
  if (parsed.username || parsed.password) {
    const err = new Error('URL do fornecedor não pode conter credenciais.');
    err.status = 400;
    err.code = 'VALIDATION_ERROR';
    throw err;
  }
  if (isPrivateOrLocalHostname(parsed.hostname)) {
    const err = new Error('URL do fornecedor não pode apontar para endereço local ou privado.');
    err.status = 400;
    err.code = 'VALIDATION_ERROR';
    throw err;
  }

  return parsed.toString();
}

export function normalizeMarketplaces(input) {
  let list = [];
  if (Array.isArray(input)) {
    list = input;
  } else if (typeof input === 'string' && input.trim()) {
    list = input.split(',');
  }
  const valid = [...new Set(list.map((m) => String(m).trim().toLowerCase()).filter((m) => MARKETPLACE_META[m]))];
  return valid.length > 0 ? valid : [...DEFAULT_MARKETPLACES];
}

/**
 * Converte números no formato brasileiro ("1.250,90", "1.250", "R$ 39,90") ou ponto decimal ("39.90").
 */
export function parseBrazilianNumber(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw.replace(/[^\d.,]/g, '').trim();
  if (!cleaned) return null;
  if (cleaned.includes(',')) {
    const normalized = cleaned.replace(/\./g, '').replace(',', '.');
    const num = Number.parseFloat(normalized);
    return Number.isFinite(num) ? num : null;
  }
  if (/^\d{1,3}(?:\.\d{3})+$/.test(cleaned)) {
    const num = Number.parseInt(cleaned.replace(/\./g, ''), 10);
    return Number.isFinite(num) ? num : null;
  }
  const num = Number.parseFloat(cleaned);
  return Number.isFinite(num) ? num : null;
}

function normalizeSearchText(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function formatMeasureLabel(qty, unit) {
  const rounded = Math.round(Number(qty) * 1000) / 1000;
  if (unit === 'g' && rounded >= 1000) {
    const kg = Math.round((rounded / 1000) * 1000) / 1000;
    return `${kg} kg`;
  }
  if (unit === 'ml' && rounded >= 1000) {
    const liters = Math.round((rounded / 1000) * 1000) / 1000;
    return `${liters} L`;
  }
  return `${rounded} ${unit}`;
}

/**
 * Extrai peso/volume e multiplicador de kit a partir de títulos ou termos de busca.
 */
export function extractMeasureFromText(text) {
  const norm = normalizeSearchText(text);
  if (!norm) return null;

  let packCount = 1;
  const packPatterns = [
    /\b(?:kit|pack|combo|caixa|cx|fardo)\s*(?:com|c\/|de)?\s*(\d{1,2})\b/i,
    /\b(\d{1,2})\s*[xX]\s*(?=\d|\w)/i,
    /\b(?:c\/|com)\s*(\d{1,2})\s*(?:un|unidades?|latas?|caixas?|pcts?|pacotes?|potes?|frascos?|tabletes?|barras?)\b/i,
    /\b(\d{1,2})\s*(?:un|unidades|latas|caixas|pacotes|potes|frascos)\b/i,
  ];

  for (const regex of packPatterns) {
    const m = norm.match(regex);
    if (m?.[1]) {
      const candidate = Number.parseInt(m[1], 10);
      if (candidate >= 2 && candidate <= 48) {
        packCount = candidate;
        break;
      }
    }
  }

  const measureMatches = [
    ...norm.matchAll(/(?:^|[\s(xX-])(\d+(?:[.,]\d+)?)\s*(kg|kilos?|quilos?|g|gr|gramas?|ml|lt|litros?|l)\b/gi),
  ];

  if (measureMatches.length > 0) {
    let bestMeasure = null;
    for (const m of measureMatches) {
      const rawNum = parseBrazilianNumber(m[1]);
      if (!rawNum || rawNum <= 0) continue;
      const rawUnit = m[2].toLowerCase();
      let category = 'MASS';
      let baseUnit = 'g';
      let baseQty = rawNum;

      if (rawUnit.startsWith('k') || rawUnit.startsWith('q')) {
        category = 'MASS';
        baseUnit = 'g';
        baseQty = rawNum * 1000;
      } else if (rawUnit.startsWith('g')) {
        category = 'MASS';
        baseUnit = 'g';
        baseQty = rawNum;
      } else if (rawUnit === 'ml') {
        category = 'VOLUME';
        baseUnit = 'ml';
        baseQty = rawNum;
      } else if (rawUnit.startsWith('l')) {
        category = 'VOLUME';
        baseUnit = 'ml';
        baseQty = rawNum * 1000;
      }

      if (!bestMeasure || baseQty > bestMeasure.perPackQty) {
        bestMeasure = {
          category,
          baseUnit,
          perPackQty: Math.round(baseQty * 1000) / 1000,
        };
      }
    }

    if (bestMeasure) {
      const totalBaseQty = Math.round(bestMeasure.perPackQty * packCount * 1000) / 1000;
      const perUnitLabel = formatMeasureLabel(bestMeasure.perPackQty, bestMeasure.baseUnit);
      const label = packCount > 1 ? `${packCount}x ${perUnitLabel}` : perUnitLabel;
      return {
        category: bestMeasure.category,
        packCount,
        perPackQty: bestMeasure.perPackQty,
        totalBaseQty,
        unit: bestMeasure.baseUnit,
        label,
      };
    }
  }

  if (packCount > 1) {
    return {
      category: 'COUNT',
      packCount,
      perPackQty: 1,
      totalBaseQty: packCount,
      unit: 'un',
      label: `${packCount} un`,
    };
  }

  return null;
}

/**
 * Resolve a medida-alvo do item de estoque para comparação justa de preços.
 */
export function resolveTargetMeasure(stockContext = {}, prompt = '') {
  const controlUnit = String(stockContext?.unit || '').trim().toLowerCase();
  // Se o controle já é por kg ou L, o custo unitário do item sempre referencia 1 kg / 1 L
  if (controlUnit === 'kg') {
    return { category: 'MASS', totalBaseQty: 1000, unit: 'g', label: '1 kg' };
  }
  if (controlUnit === 'l') {
    return { category: 'VOLUME', totalBaseQty: 1000, unit: 'ml', label: '1 L' };
  }

  const pkgWeight = Number(
    stockContext?.package_weight ?? stockContext?.packageWeight ?? 0
  );
  const pkgUnit = String(
    stockContext?.package_weight_unit ?? stockContext?.packageWeightUnit ?? ''
  ).trim();

  if (Number.isFinite(pkgWeight) && pkgWeight > 0) {
    const lower = pkgUnit.toLowerCase();
    if (lower === 'kg') {
      return {
        category: 'MASS',
        totalBaseQty: Math.round(pkgWeight * 1000 * 1000) / 1000,
        unit: 'g',
        label: formatMeasureLabel(pkgWeight * 1000, 'g'),
      };
    }
    if (lower === 'g') {
      return {
        category: 'MASS',
        totalBaseQty: Math.round(pkgWeight * 1000) / 1000,
        unit: 'g',
        label: formatMeasureLabel(pkgWeight, 'g'),
      };
    }
    if (lower === 'l') {
      return {
        category: 'VOLUME',
        totalBaseQty: Math.round(pkgWeight * 1000 * 1000) / 1000,
        unit: 'ml',
        label: formatMeasureLabel(pkgWeight * 1000, 'ml'),
      };
    }
    if (lower === 'ml') {
      return {
        category: 'VOLUME',
        totalBaseQty: Math.round(pkgWeight * 1000) / 1000,
        unit: 'ml',
        label: formatMeasureLabel(pkgWeight, 'ml'),
      };
    }
    return {
      category: 'COUNT',
      totalBaseQty: Math.round(pkgWeight * 1000) / 1000,
      unit: 'un',
      label: `${Math.round(pkgWeight * 1000) / 1000} un`,
    };
  }

  const fromPrompt = extractMeasureFromText(prompt || stockContext?.network_search_query || stockContext?.name || '');
  if (fromPrompt) return fromPrompt;

  if (controlUnit === 'g') {
    return { category: 'MASS', totalBaseQty: 1, unit: 'g', label: '1 g' };
  }
  if (controlUnit === 'ml') {
    return { category: 'VOLUME', totalBaseQty: 1, unit: 'ml', label: '1 ml' };
  }
  return null;
}

/**
 * Normaliza o preço do anúncio encontrado para o peso/unidade do insumo em estoque.
 */
export function normalizePriceForTarget(listingPrice, listingOriginalPrice, title, targetMeasure) {
  const cleanListingPrice = roundCurrency(listingPrice);
  const cleanListingOriginal =
    listingOriginalPrice && listingOriginalPrice > cleanListingPrice
      ? roundCurrency(listingOriginalPrice)
      : null;

  const listingMeasure = extractMeasureFromText(title);
  if (!targetMeasure || !listingMeasure) {
    return {
      effectivePrice: cleanListingPrice,
      effectiveOriginalPrice: cleanListingOriginal,
      listingPrice: cleanListingPrice,
      listingOriginalPrice: cleanListingOriginal,
      detectedMeasureLabel: listingMeasure?.label || null,
      priceNormalized: false,
      measureMismatch: false,
    };
  }

  if (targetMeasure.category !== listingMeasure.category) {
    return {
      effectivePrice: cleanListingPrice,
      effectiveOriginalPrice: cleanListingOriginal,
      listingPrice: cleanListingPrice,
      listingOriginalPrice: cleanListingOriginal,
      detectedMeasureLabel: listingMeasure.label,
      priceNormalized: false,
      measureMismatch: true,
    };
  }

  const factor = targetMeasure.totalBaseQty / listingMeasure.totalBaseQty;
  if (Math.abs(factor - 1) <= 0.08) {
    return {
      effectivePrice: cleanListingPrice,
      effectiveOriginalPrice: cleanListingOriginal,
      listingPrice: cleanListingPrice,
      listingOriginalPrice: cleanListingOriginal,
      detectedMeasureLabel: listingMeasure.label,
      priceNormalized: false,
      measureMismatch: false,
    };
  }

  if (factor >= 0.02 && factor <= 50) {
    const effectivePrice = roundCurrency(cleanListingPrice * factor);
    const effectiveOriginalPrice = cleanListingOriginal
      ? roundCurrency(cleanListingOriginal * factor)
      : null;
    if (effectivePrice > 0) {
      return {
        effectivePrice,
        effectiveOriginalPrice:
          effectiveOriginalPrice && effectiveOriginalPrice > effectivePrice
            ? effectiveOriginalPrice
            : null,
        listingPrice: cleanListingPrice,
        listingOriginalPrice: cleanListingOriginal,
        detectedMeasureLabel: listingMeasure.label,
        priceNormalized: true,
        measureMismatch: false,
      };
    }
  }

  return {
    effectivePrice: cleanListingPrice,
    effectiveOriginalPrice: cleanListingOriginal,
    listingPrice: cleanListingPrice,
    listingOriginalPrice: cleanListingOriginal,
    detectedMeasureLabel: listingMeasure.label,
    priceNormalized: false,
    measureMismatch: true,
  };
}

function tokenizeRelevantWords(text) {
  return normalizeSearchText(text)
    .replace(/(\d+(?:[.,]\d+)?)\s*(?:kg|g|gr|ml|l|lt)\b/gi, ' ')
    .split(/[^a-z0-9]+/)
    .filter((tok) => tok.length >= 2 && !STOPWORDS.has(tok));
}

function computeRelevanceScore(query, title) {
  const qTokens = [...new Set(tokenizeRelevantWords(query))];
  if (qTokens.length === 0) return 1;
  const titleWords = new Set(tokenizeRelevantWords(title));
  const titleNorm = normalizeSearchText(title);
  let hits = 0;
  for (const tok of qTokens) {
    if (titleWords.has(tok) || titleNorm.includes(tok)) {
      hits += 1;
    }
  }
  return Math.round((hits / qTokens.length) * 100) / 100;
}

function medianOf(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

/**
 * Pontua, remove outliers/anúncios irrelevantes e escolhe o melhor candidato normalizado.
 */
export function selectBestCandidate(rawCandidates, { query = '', targetMeasure = null, referenceCost = 0 } = {}) {
  const valid = (Array.isArray(rawCandidates) ? rawCandidates : [])
    .filter((c) => c && Number.isFinite(Number(c.price)) && Number(c.price) > 0.5)
    .map((c) => {
      const normalized = normalizePriceForTarget(
        Number(c.price),
        c.originalPrice ? Number(c.originalPrice) : null,
        c.title || query,
        targetMeasure
      );
      const relevanceScore = computeRelevanceScore(query, c.title || query);
      return {
        ...c,
        title: String(c.title || query).trim().slice(0, 240),
        ...normalized,
        relevanceScore,
      };
    });

  if (valid.length === 0) return { best: null, rankedCandidates: [] };

  // 1. Filtra resultados com baixa aderência textual se houver resultados aderentes
  const maxRel = Math.max(...valid.map((c) => c.relevanceScore));
  let pool =
    maxRel >= 0.4
      ? valid.filter((c) => c.relevanceScore >= 0.25)
      : valid;
  if (pool.length === 0) pool = valid;

  // 2. Remove outliers suspeitos (< 30% da mediana quando houver 3+ candidatos ou < 20% do custo referência)
  if (pool.length >= 3) {
    const med = medianOf(pool.map((c) => c.effectivePrice));
    const filtered = pool.filter((c) => c.effectivePrice >= med * 0.3);
    if (filtered.length > 0) pool = filtered;
  }

  const ref = Number(referenceCost || 0);
  if (ref > 0 && pool.length >= 2) {
    const nonExtreme = pool.filter((c) => c.effectivePrice >= ref * 0.2);
    if (nonExtreme.length > 0) pool = nonExtreme;
  }

  const sorted = [...pool].sort((a, b) => {
    if (a.measureMismatch !== b.measureMismatch) {
      return a.measureMismatch ? 1 : -1;
    }
    if (Math.abs(a.relevanceScore - b.relevanceScore) > 0.25) {
      return b.relevanceScore - a.relevanceScore;
    }
    return a.effectivePrice - b.effectivePrice;
  });

  const best = sorted[0];
  const rankedCandidates = sorted.slice(0, 3).map((c) => ({
    title: c.title,
    effectivePrice: c.effectivePrice,
    listingPrice: c.listingPrice,
    detectedMeasureLabel: c.detectedMeasureLabel,
    priceNormalized: c.priceNormalized,
    measureMismatch: c.measureMismatch,
    relevanceScore: c.relevanceScore,
    sourceUrl: c.sourceUrl,
  }));

  return { best, rankedCandidates };
}

function collectJsonLdNodes(parsed, acc = []) {
  if (!parsed || typeof parsed !== 'object') return acc;
  if (Array.isArray(parsed)) {
    for (const item of parsed) collectJsonLdNodes(item, acc);
    return acc;
  }
  acc.push(parsed);
  if (Array.isArray(parsed['@graph'])) {
    collectJsonLdNodes(parsed['@graph'], acc);
  }
  if (Array.isArray(parsed.itemListElement)) {
    for (const el of parsed.itemListElement) {
      collectJsonLdNodes(el?.item || el, acc);
    }
  }
  return acc;
}

function extractOfferFromJsonLdNode(node) {
  const offersList = node?.offers
    ? Array.isArray(node.offers)
      ? node.offers
      : [node.offers]
    : [node];

  for (const offer of offersList) {
    if (!offer || typeof offer !== 'object') continue;
    const currency = String(offer.priceCurrency || offer?.priceSpecification?.priceCurrency || '').toUpperCase();
    if (currency && currency !== 'BRL') continue;

    const priceVal =
      offer.price ??
      offer.lowPrice ??
      offer?.priceSpecification?.price ??
      node?.price;
    if (priceVal === undefined || priceVal === null) continue;
    const price = parseBrazilianNumber(String(priceVal));
    if (price && price > 0.5) {
      const origRaw =
        offer.highPrice ??
        offer?.priceSpecification?.referenceQuantity?.price ??
        node?.highPrice;
      const originalPrice = origRaw ? parseBrazilianNumber(String(origRaw)) : null;
      return {
        price: roundCurrency(price),
        originalPrice: originalPrice && originalPrice > price ? roundCurrency(originalPrice) : null,
      };
    }
  }
  return null;
}

/**
 * Extract product price and title from an arbitrary HTML product/search page using JSON-LD
 * (@graph/ItemList support), OpenGraph/meta price tags, or context-filtered BRL patterns.
 */
export function parsePriceFromHtml(html) {
  if (!html || typeof html !== 'string') return null;

  const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  const ogTitleMatch = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i);
  const title = (ogTitleMatch?.[1] || titleMatch?.[1] || '').trim().slice(0, 240);

  // 1. JSON-LD blocks (including @graph and ItemList)
  const ldBlocks = [...html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  for (const match of ldBlocks) {
    try {
      const parsed = JSON.parse(match[1].trim());
      const nodes = collectJsonLdNodes(parsed);
      for (const node of nodes) {
        const extracted = extractOfferFromJsonLdNode(node);
        if (extracted) {
          return {
            title: String(node?.name || title).trim().slice(0, 240),
            price: extracted.price,
            originalPrice: extracted.originalPrice,
          };
        }
      }
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  }

  // 2. Meta price tags
  const metaPricePatterns = [
    /<meta[^>]+property=["']product:price:amount["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+property=["']og:price:amount["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+itemprop=["']price["'][^>]+content=["']([^"']+)["']/i,
  ];
  for (const regex of metaPricePatterns) {
    const m = html.match(regex);
    if (m?.[1]) {
      const price = parseBrazilianNumber(m[1]);
      if (price && price > 0.5) {
        return { title, price: roundCurrency(price), originalPrice: null };
      }
    }
  }

  // 3. Fallback textual BRL sem scripts/estilos e ignorando parcelas/frete/cupons
  const visibleText = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ');

  const dePorMatch = visibleText.match(
    /\bde\s*R\$\s*(\d{1,4}(?:\.\d{3})*,\d{2})\s*por\s*R\$\s*(\d{1,4}(?:\.\d{3})*,\d{2})/i
  );
  if (dePorMatch) {
    const orig = parseBrazilianNumber(dePorMatch[1]);
    const promo = parseBrazilianNumber(dePorMatch[2]);
    if (promo && promo > 0.5) {
      return {
        title,
        price: roundCurrency(promo),
        originalPrice: orig && orig > promo ? roundCurrency(orig) : null,
      };
    }
  }

  const brlMatches = [...visibleText.matchAll(/R\$\s*(\d{1,4}(?:\.\d{3})*,\d{2})/g)];
  const prices = [];
  for (const m of brlMatches) {
    const rawPrefix = visibleText.slice(Math.max(0, (m.index || 0) - 28), m.index || 0);
    const prevCurrencyIdx = rawPrefix.lastIndexOf('R$');
    const prefix = prevCurrencyIdx >= 0 ? rawPrefix.slice(prevCurrencyIdx + 2) : rawPrefix;
    const suffix = visibleText.slice((m.index || 0) + m[0].length, (m.index || 0) + m[0].length + 24);
    if (NON_PRICE_CONTEXT_RE.test(prefix) || /^\s*(?:de\s+)?(?:off|desconto)/i.test(suffix)) {
      continue;
    }
    const p = parseBrazilianNumber(m[1]);
    if (p !== null && p > 0.5) {
      prices.push(p);
    }
  }

  if (prices.length > 0) {
    let filtered = prices;
    if (prices.length >= 3) {
      const med = medianOf(prices);
      const nonOutliers = prices.filter((p) => p >= med * 0.3);
      if (nonOutliers.length > 0) filtered = nonOutliers;
    }
    const minPrice = Math.min(...filtered);
    const maxPrice = Math.max(...filtered);
    return {
      title,
      price: roundCurrency(minPrice),
      originalPrice: maxPrice > minPrice && maxPrice <= minPrice * 2 ? roundCurrency(maxPrice) : null,
    };
  }

  return null;
}

function buildQuoteResult(stockItem, rawQuote, targetMeasure = null) {
  const reference = Number(stockItem?.reference_cost || stockItem?.unit_cost || 0);
  const effectivePrice = roundCurrency(
    rawQuote.effectivePrice ?? rawQuote.foundPrice
  );
  const rawOrig = rawQuote.effectiveOriginalPrice ?? rawQuote.originalPrice ?? null;
  const effectiveOriginalPrice = rawOrig && rawOrig > effectivePrice ? roundCurrency(rawOrig) : null;

  let isPromotion = false;
  let discountPct = 0;

  if (effectiveOriginalPrice && effectiveOriginalPrice > effectivePrice) {
    isPromotion = true;
    discountPct = roundCurrency(
      ((effectiveOriginalPrice - effectivePrice) / effectiveOriginalPrice) * 100
    );
  } else if (reference > 0 && effectivePrice <= reference * 0.92) {
    isPromotion = true;
    discountPct = roundCurrency(((reference - effectivePrice) / reference) * 100);
  }

  return {
    marketplace: rawQuote.marketplace || 'url',
    provider: rawQuote.provider,
    queryUsed: rawQuote.queryUsed,
    foundTitle: (rawQuote.foundTitle || '').slice(0, 250),
    foundPrice: effectivePrice,
    originalPrice: effectiveOriginalPrice,
    listingPrice: roundCurrency(rawQuote.listingPrice ?? rawQuote.foundPrice),
    listingOriginalPrice: rawQuote.listingOriginalPrice
      ? roundCurrency(rawQuote.listingOriginalPrice)
      : null,
    detectedMeasureLabel: rawQuote.detectedMeasureLabel || null,
    targetMeasureLabel: targetMeasure?.label || null,
    priceNormalized: Boolean(rawQuote.priceNormalized),
    measureMismatch: Boolean(rawQuote.measureMismatch),
    relevanceScore: rawQuote.relevanceScore ?? 1,
    candidates: rawQuote.candidates || [],
    isPromotion,
    discountPct,
    sourceUrl: rawQuote.sourceUrl,
  };
}

function extractMlAmounts(fragment) {
  return [
    ...fragment.matchAll(
      /andes-money-amount__fraction[^>]*>([\d.]+)<\/span>(?:<span[^>]*andes-money-amount__cents[^>]*>(\d{2})<\/span>)?/gi
    ),
  ]
    .map((m) => parseBrazilianNumber(m[2] ? `${m[1]},${m[2]}` : m[1]))
    .filter((n) => n !== null && n > 0.5);
}

function parseMercadoLivreHtmlCards(html, query, searchPageUrl) {
  const cardBlocks = html.split(/(?=<li[^>]+class=["'][^"']*ui-search-layout__item|<div[^>]+class=["'][^"']*poly-card\b)/i);
  const candidates = [];

  for (const block of cardBlocks) {
    if (!/andes-money-amount__fraction/i.test(block)) continue;
    const titleMatch =
      block.match(/poly-component__title[^>]*>([^<]{4,220})</i) ||
      block.match(/ui-search-item__title[^>]*>([^<]{4,220})</i) ||
      block.match(/<a[^>]+title=["']([^"']{4,220})["']/i);

    // Exclui bloco de parcelamento (ex.: 12x de R$ 4,90) para nao confundir parcela com preco a vista
    const withoutInstallments = block.split(
      /(?:poly-price__installments|ui-search-installments|ui-search-item__group__element--installments)/i
    )[0];

    const previousSection = withoutInstallments.match(/andes-money-amount--previous[\s\S]{0,350}/i)?.[0] || '';
    const originalPrices = previousSection ? extractMlAmounts(previousSection) : [];

    const currentSectionMatch = withoutInstallments.match(/poly-price__current[\s\S]{0,450}/i);
    const currentHtml = currentSectionMatch
      ? currentSectionMatch[0]
      : previousSection
      ? withoutInstallments.replace(previousSection, '')
      : withoutInstallments;
    const currentPrices = extractMlAmounts(currentHtml);

    if (currentPrices.length === 0) continue;

    const currentPrice = currentPrices[0];
    const originalPrice = originalPrices.length > 0 && originalPrices[0] > currentPrice
      ? originalPrices[0]
      : null;
    const linkMatch = block.match(/href=["'](https:\/\/[^"']*mercadolivre\.com\.br[^"']+)["']/i);

    candidates.push({
      title: titleMatch?.[1]?.trim() || query,
      price: currentPrice,
      originalPrice,
      sourceUrl: linkMatch?.[1] || searchPageUrl,
    });
  }

  return candidates;
}

/**
 * Search Mercado Livre Brasil (API com ranking + HTML card fallback).
 */
async function searchMercadoLivre(query, fetcher, context = {}) {
  const mlApiUrl = `https://api.mercadolibre.com/sites/MLB/search?q=${encodeURIComponent(query)}&limit=12`;
  const searchPageUrl = MARKETPLACE_META.mercadolivre.buildSearchUrl(query);

  const response = await fetcher(mlApiUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; DocieGestao/1.0)',
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(9000),
  });

  if (response.ok) {
    const data = await response.json().catch(() => null);
    const rawCandidates = (Array.isArray(data?.results) ? data.results : [])
      .filter((r) => typeof r.price === 'number' && r.price > 0)
      .map((r) => ({
        title: r.title || query,
        price: r.price,
        originalPrice:
          typeof r.original_price === 'number' && r.original_price > r.price
            ? r.original_price
            : null,
        sourceUrl: r.permalink || searchPageUrl,
      }));

    if (rawCandidates.length > 0) {
      const { best, rankedCandidates } = selectBestCandidate(rawCandidates, {
        query,
        targetMeasure: context.targetMeasure,
        referenceCost: context.referenceCost,
      });
      if (best) {
        return {
          marketplace: 'mercadolivre',
          provider: 'Mercado Livre',
          queryUsed: query,
          foundTitle: best.title,
          foundPrice: best.effectivePrice,
          originalPrice: best.effectiveOriginalPrice,
          listingPrice: best.listingPrice,
          listingOriginalPrice: best.listingOriginalPrice,
          detectedMeasureLabel: best.detectedMeasureLabel,
          priceNormalized: best.priceNormalized,
          measureMismatch: best.measureMismatch,
          relevanceScore: best.relevanceScore,
          candidates: rankedCandidates,
          sourceUrl: best.sourceUrl || searchPageUrl,
        };
      }
    }
  }

  // Fallback to public HTML search page
  const htmlRes = await fetcher(searchPageUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/125.0 Safari/537.36',
      Accept: 'text/html,application/xhtml+xml',
      'Accept-Language': 'pt-BR,pt;q=0.9',
    },
    signal: AbortSignal.timeout(9000),
  });
  if (!htmlRes.ok) {
    throw new Error(`Mercado Livre indisponível no momento (HTTP ${htmlRes.status}).`);
  }
  const html = await htmlRes.text();
  const cardCandidates = parseMercadoLivreHtmlCards(html, query, searchPageUrl);
  if (cardCandidates.length > 0) {
    const { best, rankedCandidates } = selectBestCandidate(cardCandidates, {
      query,
      targetMeasure: context.targetMeasure,
      referenceCost: context.referenceCost,
    });
    if (best) {
      return {
        marketplace: 'mercadolivre',
        provider: 'Mercado Livre',
        queryUsed: query,
        foundTitle: best.title,
        foundPrice: best.effectivePrice,
        originalPrice: best.effectiveOriginalPrice,
        listingPrice: best.listingPrice,
        listingOriginalPrice: best.listingOriginalPrice,
        detectedMeasureLabel: best.detectedMeasureLabel,
        priceNormalized: best.priceNormalized,
        measureMismatch: best.measureMismatch,
        relevanceScore: best.relevanceScore,
        candidates: rankedCandidates,
        sourceUrl: best.sourceUrl || searchPageUrl,
      };
    }
  }

  const parsed = parsePriceFromHtml(html);
  if (!parsed) {
    throw new Error(`Nenhum preço identificado no Mercado Livre para "${query}".`);
  }
  const { best, rankedCandidates } = selectBestCandidate(
    [{ title: parsed.title || query, price: parsed.price, originalPrice: parsed.originalPrice, sourceUrl: searchPageUrl }],
    { query, targetMeasure: context.targetMeasure, referenceCost: context.referenceCost }
  );
  if (!best) {
    throw new Error(`Nenhum preço válido identificado no Mercado Livre para "${query}".`);
  }
  return {
    marketplace: 'mercadolivre',
    provider: 'Mercado Livre',
    queryUsed: query,
    foundTitle: best.title,
    foundPrice: best.effectivePrice,
    originalPrice: best.effectiveOriginalPrice,
    listingPrice: best.listingPrice,
    listingOriginalPrice: best.listingOriginalPrice,
    detectedMeasureLabel: best.detectedMeasureLabel,
    priceNormalized: best.priceNormalized,
    measureMismatch: best.measureMismatch,
    relevanceScore: best.relevanceScore,
    candidates: rankedCandidates,
    sourceUrl: searchPageUrl,
  };
}

/**
 * Search Shopee Brasil (public search API + HTML fallback).
 */
async function searchShopee(query, fetcher, context = {}) {
  const apiUrl = `https://shopee.com.br/api/v4/search/search_items?by=relevancy&keyword=${encodeURIComponent(
    query
  )}&limit=12&newest=0&order=desc&page_type=search`;
  const searchPageUrl = MARKETPLACE_META.shopee.buildSearchUrl(query);

  const response = await fetcher(apiUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/125.0 Safari/537.36',
      Accept: 'application/json',
      'Accept-Language': 'pt-BR,pt;q=0.9',
    },
    signal: AbortSignal.timeout(9000),
  });

  if (response.ok) {
    const data = await response.json().catch(() => null);
    const rawItems = Array.isArray(data?.items) ? data.items : [];
    const rawCandidates = rawItems
      .map((entry) => entry?.item_basic || entry)
      .filter((item) => item && typeof item.price === 'number' && item.price > 0)
      .map((item) => {
        // Shopee v4 stores BRL prices multiplied by 100000 (ex.: R$ 5,00 = 500000)
        const price = item.price >= 1000 ? roundCurrency(item.price / 100000) : roundCurrency(item.price);
        const origRaw = item.price_before_discount;
        const origPrice =
          typeof origRaw === 'number' && origRaw > 0
            ? origRaw >= 1000
              ? roundCurrency(origRaw / 100000)
              : roundCurrency(origRaw)
            : null;
        return {
          title: item.name || query,
          price,
          originalPrice: origPrice && origPrice > price ? origPrice : null,
          sourceUrl:
            item.shopid && item.itemid
              ? `https://shopee.com.br/product/${item.shopid}/${item.itemid}`
              : searchPageUrl,
        };
      });

    if (rawCandidates.length > 0) {
      const { best, rankedCandidates } = selectBestCandidate(rawCandidates, {
        query,
        targetMeasure: context.targetMeasure,
        referenceCost: context.referenceCost,
      });
      if (best) {
        return {
          marketplace: 'shopee',
          provider: 'Shopee',
          queryUsed: query,
          foundTitle: best.title,
          foundPrice: best.effectivePrice,
          originalPrice: best.effectiveOriginalPrice,
          listingPrice: best.listingPrice,
          listingOriginalPrice: best.listingOriginalPrice,
          detectedMeasureLabel: best.detectedMeasureLabel,
          priceNormalized: best.priceNormalized,
          measureMismatch: best.measureMismatch,
          relevanceScore: best.relevanceScore,
          candidates: rankedCandidates,
          sourceUrl: best.sourceUrl || searchPageUrl,
        };
      }
    }
  }

  // Fallback to HTML parsing
  const htmlRes = await fetcher(searchPageUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/125.0 Safari/537.36',
      Accept: 'text/html,application/xhtml+xml',
      'Accept-Language': 'pt-BR,pt;q=0.9',
    },
    signal: AbortSignal.timeout(9000),
  });
  if (!htmlRes.ok) {
    throw new Error(`Shopee indisponível para consulta automática (HTTP ${htmlRes.status}).`);
  }
  const html = await htmlRes.text();
  const parsed = parsePriceFromHtml(html);
  if (!parsed) {
    throw new Error(`Shopee exigiu verificação/JS para "${query}". Use o link direto.`);
  }
  const { best, rankedCandidates } = selectBestCandidate(
    [{ title: parsed.title || query, price: parsed.price, originalPrice: parsed.originalPrice, sourceUrl: searchPageUrl }],
    { query, targetMeasure: context.targetMeasure, referenceCost: context.referenceCost }
  );
  if (!best) {
    throw new Error(`Shopee não retornou preço válido para "${query}".`);
  }
  return {
    marketplace: 'shopee',
    provider: 'Shopee',
    queryUsed: query,
    foundTitle: best.title,
    foundPrice: best.effectivePrice,
    originalPrice: best.effectiveOriginalPrice,
    listingPrice: best.listingPrice,
    listingOriginalPrice: best.listingOriginalPrice,
    detectedMeasureLabel: best.detectedMeasureLabel,
    priceNormalized: best.priceNormalized,
    measureMismatch: best.measureMismatch,
    relevanceScore: best.relevanceScore,
    candidates: rankedCandidates,
    sourceUrl: searchPageUrl,
  };
}

function parseAmazonCardFragment(cardHtml, query, searchPageUrl) {
  const cleanedHtml = cardHtml.replace(
    /<span[^>]+class=["'][^"']*a-text-price[^"']*["'][^>]*>[\s\S]*?<\/span>(?:\s*<\/span>)?/gi,
    ''
  );
  const priceMatch = cleanedHtml.match(
    /a-price-whole[^>]*>([\d.]+)<[\s\S]{0,120}?a-price-fraction[^>]*>(\d{2})</i
  );
  if (!priceMatch) return null;

  const foundPrice = parseBrazilianNumber(`${priceMatch[1]},${priceMatch[2]}`);
  if (!foundPrice || foundPrice <= 0.5) return null;

  const origMatch = cardHtml.match(/a-text-price[^>]*>[\s\S]{0,160}?R\$\s*([\d.]+,\d{2})/i);
  const originalPrice = origMatch ? parseBrazilianNumber(origMatch[1]) : null;
  const asinAttr = cardHtml.match(/data-asin=["']([A-Z0-9]{10})["']/i);
  const asinUrl = cardHtml.match(/\/dp\/([A-Z0-9]{10})/i);
  const asin = asinAttr?.[1] || asinUrl?.[1] || null;
  const h2Match =
    cardHtml.match(/<h2[^>]*>[\s\S]{0,260}?<span[^>]*>([^<]{4,220})<\/span>/i) ||
    cardHtml.match(/<h2[^>]*>\s*([^<]{4,220})\s*<\/h2>/i);
  const sponsored = /\b(?:Patrocinado|Sponsored|s-sponsored-label)\b/i.test(cardHtml);

  return {
    title: h2Match?.[1]?.trim() || query,
    price: roundCurrency(foundPrice),
    originalPrice: originalPrice && originalPrice > foundPrice ? roundCurrency(originalPrice) : null,
    sourceUrl: asin ? `https://www.amazon.com.br/dp/${asin}` : searchPageUrl,
    sponsored,
  };
}

/**
 * Search Amazon Brasil (per-card search parser ignoring sponsored clutter + HTML fallback).
 */
async function searchAmazon(query, fetcher, context = {}) {
  const searchPageUrl = MARKETPLACE_META.amazon.buildSearchUrl(query);

  const response = await fetcher(searchPageUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/125.0 Safari/537.36',
      Accept: 'text/html,application/xhtml+xml',
      'Accept-Language': 'pt-BR,pt;q=0.9',
    },
    signal: AbortSignal.timeout(9000),
  });

  if (!response.ok) {
    throw new Error(`Amazon indisponível para consulta automática (HTTP ${response.status}).`);
  }

  const html = await response.text();
  const cardBlocks = html.split(/(?=<div[^>]+(?:data-component-type=["']s-search-result["']|data-asin=["'][A-Z0-9]{10}["']))/i);
  const parsedCards = [];

  for (const block of cardBlocks) {
    if (!/data-component-type=["']s-search-result["']|data-asin=["'][A-Z0-9]{10}["']/i.test(block)) {
      continue;
    }
    const card = parseAmazonCardFragment(block, query, searchPageUrl);
    if (card) parsedCards.push(card);
  }

  // Se houver blocos orgânicos válidos, descartar anúncios patrocinados
  const organicCards = parsedCards.filter((c) => !c.sponsored);
  const cardPool = organicCards.length > 0 ? organicCards : parsedCards;

  if (cardPool.length > 0) {
    const { best, rankedCandidates } = selectBestCandidate(cardPool, {
      query,
      targetMeasure: context.targetMeasure,
      referenceCost: context.referenceCost,
    });
    if (best) {
      return {
        marketplace: 'amazon',
        provider: 'Amazon',
        queryUsed: query,
        foundTitle: best.title,
        foundPrice: best.effectivePrice,
        originalPrice: best.effectiveOriginalPrice,
        listingPrice: best.listingPrice,
        listingOriginalPrice: best.listingOriginalPrice,
        detectedMeasureLabel: best.detectedMeasureLabel,
        priceNormalized: best.priceNormalized,
        measureMismatch: best.measureMismatch,
        relevanceScore: best.relevanceScore,
        candidates: rankedCandidates,
        sourceUrl: best.sourceUrl || searchPageUrl,
      };
    }
  }

  // Fallback para snippets simplificados sem data-component-type
  const singleCard = parseAmazonCardFragment(html, query, searchPageUrl);
  if (singleCard) {
    const { best, rankedCandidates } = selectBestCandidate([singleCard], {
      query,
      targetMeasure: context.targetMeasure,
      referenceCost: context.referenceCost,
    });
    if (best) {
      return {
        marketplace: 'amazon',
        provider: 'Amazon',
        queryUsed: query,
        foundTitle: best.title,
        foundPrice: best.effectivePrice,
        originalPrice: best.effectiveOriginalPrice,
        listingPrice: best.listingPrice,
        listingOriginalPrice: best.listingOriginalPrice,
        detectedMeasureLabel: best.detectedMeasureLabel,
        priceNormalized: best.priceNormalized,
        measureMismatch: best.measureMismatch,
        relevanceScore: best.relevanceScore,
        candidates: rankedCandidates,
        sourceUrl: best.sourceUrl || searchPageUrl,
      };
    }
  }

  const fallback = parsePriceFromHtml(html);
  if (!fallback) {
    throw new Error(`Amazon não retornou preços legíveis para "${query}". Use o link direto.`);
  }
  const { best, rankedCandidates } = selectBestCandidate(
    [{ title: fallback.title || query, price: fallback.price, originalPrice: fallback.originalPrice, sourceUrl: searchPageUrl }],
    { query, targetMeasure: context.targetMeasure, referenceCost: context.referenceCost }
  );
  if (!best) {
    throw new Error(`Amazon não retornou preço válido para "${query}".`);
  }
  return {
    marketplace: 'amazon',
    provider: 'Amazon',
    queryUsed: query,
    foundTitle: best.title,
    foundPrice: best.effectivePrice,
    originalPrice: best.effectiveOriginalPrice,
    listingPrice: best.listingPrice,
    listingOriginalPrice: best.listingOriginalPrice,
    detectedMeasureLabel: best.detectedMeasureLabel,
    priceNormalized: best.priceNormalized,
    measureMismatch: best.measureMismatch,
    relevanceScore: best.relevanceScore,
    candidates: rankedCandidates,
    sourceUrl: searchPageUrl,
  };
}

/**
 * Search one or more marketplaces (Mercado Livre, Shopee, Amazon) using a prompt
 * and optional stock weight/unit context for price normalization.
 */
export async function searchMarketplacesByPrompt(
  {
    prompt,
    marketplaces = DEFAULT_MARKETPLACES,
    referenceCost = 0,
    unitCost = 0,
    unit,
    packageWeight,
    packageWeightUnit,
  },
  fetcher = globalThis.fetch
) {
  const cleanPrompt = (prompt || '').trim();
  if (!cleanPrompt) {
    throw new Error('Informe um prompt de busca para consultar os marketplaces.');
  }

  const selected = normalizeMarketplaces(marketplaces);
  const stockContext = {
    reference_cost: referenceCost,
    unit_cost: unitCost,
    unit,
    package_weight: packageWeight,
    package_weight_unit: packageWeightUnit,
  };
  const targetMeasure = resolveTargetMeasure(stockContext, cleanPrompt);
  const effectiveRefCost = Number(referenceCost || unitCost || 0);

  const runners = {
    mercadolivre: searchMercadoLivre,
    shopee: searchShopee,
    amazon: searchAmazon,
  };

  const results = await Promise.all(
    selected.map(async (mp) => {
      const meta = MARKETPLACE_META[mp];
      const searchPageUrl = meta.buildSearchUrl(cleanPrompt);
      try {
        const raw = await runners[mp](cleanPrompt, fetcher, {
          targetMeasure,
          referenceCost: effectiveRefCost,
        });
        const quote = buildQuoteResult(stockContext, raw, targetMeasure);
        return {
          ...quote,
          marketplace: mp,
          provider: meta.label,
          searchPageUrl,
          success: true,
        };
      } catch (err) {
        return {
          marketplace: mp,
          provider: meta.label,
          queryUsed: cleanPrompt,
          searchPageUrl,
          success: false,
          error: err.message,
        };
      }
    })
  );

  const successful = results.filter((r) => r.success);
  let bestQuote = null;
  if (successful.length > 0) {
    bestQuote = [...successful].sort((a, b) => {
      if (a.measureMismatch !== b.measureMismatch) {
        return a.measureMismatch ? 1 : -1;
      }
      return a.foundPrice - b.foundPrice;
    })[0];
  }

  return {
    prompt: cleanPrompt,
    targetMeasure,
    marketplaces: selected,
    results,
    bestQuote,
  };
}

/**
 * Search a stock item's price on the web using either a monitored URL or selected marketplaces.
 */
export async function lookupNetworkPrice(stockItem, fetcher = globalThis.fetch, overrides = {}) {
  let prompt = (overrides.prompt || stockItem.network_search_query || stockItem.name || '').trim();
  const sourceUrl = overrides.prompt ? '' : (stockItem.network_source_url || '').trim();
  const marketplaces = normalizeMarketplaces(
    overrides.marketplaces || stockItem.network_marketplaces || DEFAULT_MARKETPLACES
  );

  // Anexa peso/medida do item automaticamente na busca quando ainda não estiver no prompt
  const pkgWeight = Number(stockItem?.package_weight ?? stockItem?.packageWeight ?? 0);
  const pkgUnit = String(stockItem?.package_weight_unit ?? stockItem?.packageWeightUnit ?? '').trim();
  if (!overrides.prompt && prompt && Number.isFinite(pkgWeight) && pkgWeight > 0 && pkgUnit) {
    const promptMeasure = extractMeasureFromText(prompt);
    if (!promptMeasure) {
      const weightText = `${Number(pkgWeight)}${pkgUnit}`;
      prompt = `${prompt} ${weightText}`.trim();
    }
  }

  if (!prompt && !sourceUrl) {
    throw new Error('Item de estoque não possui prompt de busca ou URL configurada.');
  }

  const targetMeasure = resolveTargetMeasure(stockItem, prompt);

  // Strategy 1: Direct monitored URL (validada contra SSRF)
  if (sourceUrl) {
    const safeSourceUrl = validateNetworkSourceUrl(sourceUrl);
    const response = await fetcher(safeSourceUrl, {
      headers: {
        'User-Agent': 'DocieGestao/1.0 (+price-monitor)',
        Accept: 'text/html,application/xhtml+xml,application/json',
      },
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) {
      throw new Error(`Falha ao consultar URL monitorada (HTTP ${response.status}).`);
    }
    const html = await response.text();
    const extracted = parsePriceFromHtml(html);
    if (!extracted) {
      throw new Error('Não foi possível extrair preço válido da URL monitorada.');
    }

    const normalized = normalizePriceForTarget(
      extracted.price,
      extracted.originalPrice,
      extracted.title || stockItem.name,
      targetMeasure
    );

    const quote = buildQuoteResult(
      stockItem,
      {
        marketplace: 'url',
        provider: 'URL Monitorada',
        queryUsed: safeSourceUrl,
        foundTitle: extracted.title || stockItem.name,
        foundPrice: normalized.effectivePrice,
        originalPrice: normalized.effectiveOriginalPrice,
        ...normalized,
        sourceUrl: safeSourceUrl,
      },
      targetMeasure
    );

    return {
      ...quote,
      marketplaceResults: [{ ...quote, searchPageUrl: safeSourceUrl, success: true }],
    };
  }

  // Strategy 2: Multi-marketplace search (Mercado Livre, Shopee, Amazon)
  const searchOutcome = await searchMarketplacesByPrompt(
    {
      prompt,
      marketplaces,
      referenceCost: stockItem.reference_cost,
      unitCost: stockItem.unit_cost,
      unit: stockItem.unit,
      packageWeight: stockItem.package_weight,
      packageWeightUnit: stockItem.package_weight_unit,
    },
    fetcher
  );

  if (!searchOutcome.bestQuote) {
    const reasons = searchOutcome.results
      .map((r) => `${r.provider}: ${r.error}`)
      .join(' | ');
    const err = new Error(`Não foi possível obter cotação automática para "${prompt}". (${reasons})`);
    err.marketplaceResults = searchOutcome.results;
    throw err;
  }

  return {
    ...searchOutcome.bestQuote,
    marketplaceResults: searchOutcome.results,
  };
}

/**
 * Execute network lookup for one stock item, persist quote history, update stock item fields,
 * and optionally apply the found price to unit_cost (which automatically triggers menu price suggestions).
 */
export async function checkAndSaveStockItemPrice(
  db,
  stockItemId,
  options = {},
  fetcher = globalThis.fetch
) {
  const { applyToCost = false, prompt, marketplaces, tenantId = 1 } = options;

  const { rows } = await db.query(
    `SELECT * FROM stock_items WHERE id = $1 AND tenant_id = $2`,
    [stockItemId, tenantId]
  );
  if (rows.length === 0) {
    throw new Error('Produto de estoque não encontrado.');
  }
  const stockItem = rows[0];

  const quote = await lookupNetworkPrice(stockItem, fetcher, { prompt, marketplaces });

  // Persist every successful marketplace quote in history so admin has full visibility
  const successfulQuotes = (quote.marketplaceResults || []).filter((r) => r.success);
  let mainSavedQuote = null;

  for (const mq of successfulQuotes) {
    const isBest = mq.provider === quote.provider && mq.foundPrice === quote.foundPrice;
    const { rows: quoteRows } = await db.query(
      `INSERT INTO stock_price_quotes (
        stock_item_id, provider, query_used, found_title, found_price,
        original_price, is_promotion, discount_pct, source_url, applied_to_cost, tenant_id
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
      RETURNING *`,
      [
        stockItem.id,
        mq.provider,
        mq.queryUsed,
        mq.foundTitle,
        mq.foundPrice,
        mq.originalPrice,
        mq.isPromotion,
        mq.discountPct,
        mq.sourceUrl,
        Boolean(applyToCost && isBest),
        tenantId,
      ]
    );
    if (isBest || !mainSavedQuote) {
      mainSavedQuote = quoteRows[0];
    }
  }

  const previousCost = Number(stockItem.unit_cost);
  const newUnitCost = applyToCost ? quote.foundPrice : previousCost;

  const { rows: updatedRows } = await db.query(
    `UPDATE stock_items
     SET last_network_price = $1,
         last_network_original_price = $2,
         is_promotion_found = $3,
         promotion_discount_pct = $4,
         last_network_source = $5,
         last_network_title = $6,
         last_network_link = $7,
         last_checked_at = NOW(),
         unit_cost = $8,
         reference_cost = COALESCE(reference_cost, $9),
         updated_at = NOW()
     WHERE id = $10 AND tenant_id = $11
     RETURNING *`,
    [
      quote.foundPrice,
      quote.originalPrice,
      quote.isPromotion,
      quote.discountPct,
      quote.provider,
      quote.foundTitle,
      quote.sourceUrl,
      newUnitCost,
      previousCost > 0 ? previousCost : quote.foundPrice,
      stockItem.id,
      tenantId,
    ]
  );

  let suggestions = [];
  if (applyToCost && newUnitCost !== previousCost) {
    suggestions = await generateSuggestionsForStockChange(
      db,
      stockItem.id,
      previousCost,
      newUnitCost,
      {
        isPromotion: quote.isPromotion,
        stockItemName: stockItem.name,
        tenantId,
      }
    );
  } else if (quote.isPromotion && !applyToCost) {
    suggestions = await generateSuggestionsForStockChange(
      db,
      stockItem.id,
      previousCost,
      quote.foundPrice,
      {
        isPromotion: true,
        stockItemName: `${stockItem.name} (${quote.provider})`,
        tenantId,
      }
    );
  }

  return {
    stockItem: updatedRows[0],
    quote: mainSavedQuote,
    marketplaceResults: quote.marketplaceResults || [],
    suggestions,
  };
}

/**
 * Run batch network checks for all stock items with auto_search_enabled = true.
 */
export async function runBatchNetworkPriceCheck(db, options = {}, fetcher = globalThis.fetch) {
  const hasTenantFilter = Number.isInteger(Number(options.tenantId)) && Number(options.tenantId) > 0;
  const { rows: items } = await db.query(
    `SELECT * FROM stock_items
     WHERE auto_search_enabled = TRUE
       AND (COALESCE(network_search_query, '') <> '' OR COALESCE(network_source_url, '') <> '')
       ${hasTenantFilter ? 'AND tenant_id = $1' : ''}
     ORDER BY id`,
    hasTenantFilter ? [Number(options.tenantId)] : []
  );

  const results = [];
  for (const item of items) {
    try {
      const res = await checkAndSaveStockItemPrice(
        db,
        item.id,
        { ...options, tenantId: item.tenant_id ?? options.tenantId ?? 1 },
        fetcher
      );
      results.push({
        stockItemId: item.id,
        name: item.name,
        success: true,
        quote: res.quote,
        marketplaceResults: res.marketplaceResults,
        suggestionsCount: res.suggestions.length,
      });
    } catch (err) {
      results.push({
        stockItemId: item.id,
        name: item.name,
        success: false,
        error: err.message,
        marketplaceResults: err.marketplaceResults || [],
      });
    }
  }
  return results;
}
