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

function parseBrazilianNumber(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw.replace(/[^\d.,]/g, '').trim();
  if (!cleaned) return null;
  if (cleaned.includes(',')) {
    const normalized = cleaned.replace(/\./g, '').replace(',', '.');
    const num = Number.parseFloat(normalized);
    return Number.isFinite(num) ? num : null;
  }
  const num = Number.parseFloat(cleaned);
  return Number.isFinite(num) ? num : null;
}

/**
 * Extract product price and title from an arbitrary HTML product/search page using JSON-LD,
 * OpenGraph/meta price tags, or BRL currency fallback patterns.
 */
export function parsePriceFromHtml(html) {
  if (!html || typeof html !== 'string') return null;

  const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  const ogTitleMatch = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i);
  const title = (ogTitleMatch?.[1] || titleMatch?.[1] || '').trim().slice(0, 240);

  // 1. JSON-LD blocks
  const ldBlocks = [...html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  for (const match of ldBlocks) {
    try {
      const parsed = JSON.parse(match[1].trim());
      const candidates = Array.isArray(parsed) ? parsed : [parsed];
      for (const node of candidates) {
        const offers = node?.offers ? (Array.isArray(node.offers) ? node.offers[0] : node.offers) : null;
        const priceVal = offers?.price ?? offers?.lowPrice ?? node?.price;
        if (priceVal !== undefined && priceVal !== null) {
          const price = parseBrazilianNumber(String(priceVal));
          if (price && price > 0) {
            const origRaw = offers?.highPrice ?? node?.highPrice;
            const originalPrice = origRaw ? parseBrazilianNumber(String(origRaw)) : null;
            return {
              title: node?.name || title,
              price: roundCurrency(price),
              originalPrice: originalPrice && originalPrice > price ? roundCurrency(originalPrice) : null,
            };
          }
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
      if (price && price > 0) {
        return { title, price: roundCurrency(price), originalPrice: null };
      }
    }
  }

  // 3. Fallback BRL pattern in body text
  const brlMatches = [...html.matchAll(/R\$\s*(\d{1,4}(?:\.\d{3})*,\d{2})/g)];
  if (brlMatches.length > 0) {
    const prices = brlMatches
      .map((m) => parseBrazilianNumber(m[1]))
      .filter((p) => p !== null && p > 0.5);
    if (prices.length > 0) {
      const minPrice = Math.min(...prices);
      const maxPrice = Math.max(...prices);
      return {
        title,
        price: roundCurrency(minPrice),
        originalPrice: maxPrice > minPrice && maxPrice <= minPrice * 2 ? roundCurrency(maxPrice) : null,
      };
    }
  }

  return null;
}

function buildQuoteResult(stockItem, rawQuote) {
  const reference = Number(stockItem?.reference_cost || stockItem?.unit_cost || 0);
  const foundPrice = roundCurrency(rawQuote.foundPrice);
  const originalPrice = rawQuote.originalPrice ? roundCurrency(rawQuote.originalPrice) : null;

  let isPromotion = false;
  let discountPct = 0;

  if (originalPrice && originalPrice > foundPrice) {
    isPromotion = true;
    discountPct = roundCurrency(((originalPrice - foundPrice) / originalPrice) * 100);
  } else if (reference > 0 && foundPrice <= reference * 0.92) {
    isPromotion = true;
    discountPct = roundCurrency(((reference - foundPrice) / reference) * 100);
  }

  return {
    marketplace: rawQuote.marketplace || 'url',
    provider: rawQuote.provider,
    queryUsed: rawQuote.queryUsed,
    foundTitle: (rawQuote.foundTitle || '').slice(0, 250),
    foundPrice,
    originalPrice,
    isPromotion,
    discountPct,
    sourceUrl: rawQuote.sourceUrl,
  };
}

/**
 * Search Mercado Livre Brasil (API + HTML fallback).
 */
async function searchMercadoLivre(query, fetcher) {
  const mlApiUrl = `https://api.mercadolibre.com/sites/MLB/search?q=${encodeURIComponent(query)}&limit=8`;
  const searchPageUrl = MARKETPLACE_META.mercadolivre.buildSearchUrl(query);

  const response = await fetcher(mlApiUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; DocieGestao/1.0)',
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(9000),
  });

  if (response.ok) {
    const data = await response.json();
    const results = Array.isArray(data?.results)
      ? data.results.filter((r) => typeof r.price === 'number' && r.price > 0)
      : [];

    if (results.length > 0) {
      const promoResult = results.find(
        (r) => typeof r.original_price === 'number' && r.original_price > r.price
      );
      const chosen = promoResult || [...results].sort((a, b) => a.price - b.price)[0];
      return {
        marketplace: 'mercadolivre',
        provider: 'Mercado Livre',
        queryUsed: query,
        foundTitle: chosen.title || query,
        foundPrice: roundCurrency(chosen.price),
        originalPrice:
          chosen.original_price && chosen.original_price > chosen.price
            ? roundCurrency(chosen.original_price)
            : null,
        sourceUrl: chosen.permalink || searchPageUrl,
      };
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
  const parsed = parsePriceFromHtml(html);
  if (!parsed) {
    throw new Error(`Nenhum preço identificado no Mercado Livre para "${query}".`);
  }
  return {
    marketplace: 'mercadolivre',
    provider: 'Mercado Livre',
    queryUsed: query,
    foundTitle: parsed.title || query,
    foundPrice: parsed.price,
    originalPrice: parsed.originalPrice,
    sourceUrl: searchPageUrl,
  };
}

/**
 * Search Shopee Brasil (public search API + HTML fallback).
 */
async function searchShopee(query, fetcher) {
  const apiUrl = `https://shopee.com.br/api/v4/search/search_items?by=relevancy&keyword=${encodeURIComponent(
    query
  )}&limit=8&newest=0&order=desc&page_type=search`;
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
    const normalized = rawItems
      .map((entry) => entry?.item_basic || entry)
      .filter((item) => item && typeof item.price === 'number' && item.price > 0)
      .map((item) => {
        // Shopee v4 stores BRL prices multiplied by 100000
        const price = item.price > 10000 ? roundCurrency(item.price / 100000) : roundCurrency(item.price);
        const origRaw = item.price_before_discount;
        const origPrice =
          typeof origRaw === 'number' && origRaw > 0
            ? origRaw > 10000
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

    if (normalized.length > 0) {
      const promo = normalized.find((i) => i.originalPrice && i.originalPrice > i.price);
      const chosen = promo || [...normalized].sort((a, b) => a.price - b.price)[0];
      return {
        marketplace: 'shopee',
        provider: 'Shopee',
        queryUsed: query,
        foundTitle: chosen.title,
        foundPrice: chosen.price,
        originalPrice: chosen.originalPrice,
        sourceUrl: chosen.sourceUrl,
      };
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
  return {
    marketplace: 'shopee',
    provider: 'Shopee',
    queryUsed: query,
    foundTitle: parsed.title || query,
    foundPrice: parsed.price,
    originalPrice: parsed.originalPrice,
    sourceUrl: searchPageUrl,
  };
}

/**
 * Search Amazon Brasil (HTML search parser).
 */
async function searchAmazon(query, fetcher) {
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

  // Extract Amazon search price blocks: a-price-whole + a-price-fraction
  const priceMatch = html.match(
    /a-price-whole[^>]*>([\d.]+)<[\s\S]{0,120}?a-price-fraction[^>]*>(\d{2})</i
  );
  if (priceMatch) {
    const foundPrice = parseBrazilianNumber(`${priceMatch[1]},${priceMatch[2]}`);
    if (foundPrice && foundPrice > 0) {
      const origMatch = html.match(/a-text-price[^>]*>[\s\S]{0,120}?R\$\s*([\d.]+,\d{2})/i);
      const originalPrice = origMatch ? parseBrazilianNumber(origMatch[1]) : null;
      const asinMatch = html.match(/\/dp\/([A-Z0-9]{10})/i);
      const h2Match = html.match(/<h2[^>]*>[\s\S]{0,220}?<span[^>]*>([^<]{6,180})<\/span>/i);

      return {
        marketplace: 'amazon',
        provider: 'Amazon',
        queryUsed: query,
        foundTitle: h2Match?.[1]?.trim() || query,
        foundPrice: roundCurrency(foundPrice),
        originalPrice: originalPrice && originalPrice > foundPrice ? roundCurrency(originalPrice) : null,
        sourceUrl: asinMatch ? `https://www.amazon.com.br/dp/${asinMatch[1]}` : searchPageUrl,
      };
    }
  }

  const fallback = parsePriceFromHtml(html);
  if (!fallback) {
    throw new Error(`Amazon não retornou preços legíveis para "${query}". Use o link direto.`);
  }

  return {
    marketplace: 'amazon',
    provider: 'Amazon',
    queryUsed: query,
    foundTitle: fallback.title || query,
    foundPrice: fallback.price,
    originalPrice: fallback.originalPrice,
    sourceUrl: searchPageUrl,
  };
}

/**
 * Search one or more marketplaces (Mercado Livre, Shopee, Amazon) using a prompt.
 */
export async function searchMarketplacesByPrompt(
  { prompt, marketplaces = DEFAULT_MARKETPLACES, referenceCost = 0, unitCost = 0 },
  fetcher = globalThis.fetch
) {
  const cleanPrompt = (prompt || '').trim();
  if (!cleanPrompt) {
    throw new Error('Informe um prompt de busca para consultar os marketplaces.');
  }

  const selected = normalizeMarketplaces(marketplaces);
  const stockContext = { reference_cost: referenceCost, unit_cost: unitCost };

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
        const raw = await runners[mp](cleanPrompt, fetcher);
        const quote = buildQuoteResult(stockContext, raw);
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
    bestQuote = [...successful].sort((a, b) => a.foundPrice - b.foundPrice)[0];
  }

  return {
    prompt: cleanPrompt,
    marketplaces: selected,
    results,
    bestQuote,
  };
}

/**
 * Search a stock item's price on the web using either a monitored URL or selected marketplaces.
 */
export async function lookupNetworkPrice(stockItem, fetcher = globalThis.fetch, overrides = {}) {
  const prompt = (overrides.prompt || stockItem.network_search_query || stockItem.name || '').trim();
  const sourceUrl = overrides.prompt ? '' : (stockItem.network_source_url || '').trim();
  const marketplaces = normalizeMarketplaces(
    overrides.marketplaces || stockItem.network_marketplaces || DEFAULT_MARKETPLACES
  );

  if (!prompt && !sourceUrl) {
    throw new Error('Item de estoque não possui prompt de busca ou URL configurada.');
  }

  // Strategy 1: Direct monitored URL
  if (sourceUrl) {
    const response = await fetcher(sourceUrl, {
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

    const quote = buildQuoteResult(stockItem, {
      marketplace: 'url',
      provider: 'URL Monitorada',
      queryUsed: sourceUrl,
      foundTitle: extracted.title || stockItem.name,
      foundPrice: extracted.price,
      originalPrice: extracted.originalPrice,
      sourceUrl,
    });

    return {
      ...quote,
      marketplaceResults: [{ ...quote, searchPageUrl: sourceUrl, success: true }],
    };
  }

  // Strategy 2: Multi-marketplace search (Mercado Livre, Shopee, Amazon)
  const searchOutcome = await searchMarketplacesByPrompt(
    {
      prompt,
      marketplaces,
      referenceCost: stockItem.reference_cost,
      unitCost: stockItem.unit_cost,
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
