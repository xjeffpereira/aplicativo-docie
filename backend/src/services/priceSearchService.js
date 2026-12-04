import { roundCurrency } from './couponService.js';
import { generateSuggestionsForStockChange } from './pricingSuggestionService.js';

function parseBrazilianNumber(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw.replace(/[^\d.,]/g, '').trim();
  if (!cleaned) return null;
  // Format like 1.234,56 or 49,90
  if (cleaned.includes(',')) {
    const normalized = cleaned.replace(/\./g, '').replace(',', '.');
    const num = Number.parseFloat(normalized);
    return Number.isFinite(num) ? num : null;
  }
  const num = Number.parseFloat(cleaned);
  return Number.isFinite(num) ? num : null;
}

/**
 * Extract product price and title from an arbitrary HTML product page using JSON-LD,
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

/**
 * Search a product price on the web using either a monitored URL or Mercado Livre public API.
 */
export async function lookupNetworkPrice(stockItem, fetcher = globalThis.fetch) {
  const query = (stockItem.network_search_query || stockItem.name || '').trim();
  const sourceUrl = (stockItem.network_source_url || '').trim();

  if (!query && !sourceUrl) {
    throw new Error('Item de estoque não possui termo de busca ou URL configurada.');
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

    return buildQuoteResult(stockItem, {
      provider: 'URL Monitorada',
      queryUsed: sourceUrl,
      foundTitle: extracted.title || stockItem.name,
      foundPrice: extracted.price,
      originalPrice: extracted.originalPrice,
      sourceUrl,
    });
  }

  // Strategy 2: Mercado Livre Brasil public search API (real BRL prices + original_price for promotions)
  const mlUrl = `https://api.mercadolibre.com/sites/MLB/search?q=${encodeURIComponent(query)}&limit=8`;
  const response = await fetcher(mlUrl, {
    headers: {
      'User-Agent': 'DocieGestao/1.0 (+price-monitor)',
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(10000),
  });

  if (!response.ok) {
    throw new Error(`Serviço de busca na rede respondeu HTTP ${response.status}.`);
  }

  const data = await response.json();
  const results = Array.isArray(data?.results)
    ? data.results.filter((r) => typeof r.price === 'number' && r.price > 0)
    : [];

  if (results.length === 0) {
    throw new Error(`Nenhum preço encontrado na rede para "${query}".`);
  }

  // Prioritize items with active promotion (`original_price > price`), otherwise pick best priced offer
  const promoResult = results.find(
    (r) => typeof r.original_price === 'number' && r.original_price > r.price
  );
  const chosen =
    promoResult ||
    [...results].sort((a, b) => a.price - b.price)[0];

  return buildQuoteResult(stockItem, {
    provider: 'Mercado Livre',
    queryUsed: query,
    foundTitle: chosen.title || query,
    foundPrice: roundCurrency(chosen.price),
    originalPrice:
      chosen.original_price && chosen.original_price > chosen.price
        ? roundCurrency(chosen.original_price)
        : null,
    sourceUrl: chosen.permalink || mlUrl,
  });
}

function buildQuoteResult(stockItem, rawQuote) {
  const reference = Number(stockItem.reference_cost || stockItem.unit_cost || 0);
  const foundPrice = roundCurrency(rawQuote.foundPrice);
  const originalPrice = rawQuote.originalPrice ? roundCurrency(rawQuote.originalPrice) : null;

  let isPromotion = false;
  let discountPct = 0;

  if (originalPrice && originalPrice > foundPrice) {
    isPromotion = true;
    discountPct = roundCurrency(((originalPrice - foundPrice) / originalPrice) * 100);
  } else if (reference > 0 && foundPrice <= reference * 0.92) {
    // At least 8% cheaper than current/reference cost in stock
    isPromotion = true;
    discountPct = roundCurrency(((reference - foundPrice) / reference) * 100);
  }

  return {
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
 * Execute network lookup for one stock item, persist quote history, update stock item fields,
 * and optionally apply the found price to unit_cost (which automatically triggers menu price suggestions).
 */
export async function checkAndSaveStockItemPrice(
  db,
  stockItemId,
  options = {},
  fetcher = globalThis.fetch
) {
  const { applyToCost = false } = options;

  const { rows } = await db.query(`SELECT * FROM stock_items WHERE id = $1`, [stockItemId]);
  if (rows.length === 0) {
    throw new Error('Produto de estoque não encontrado.');
  }
  const stockItem = rows[0];

  const quote = await lookupNetworkPrice(stockItem, fetcher);

  const { rows: quoteRows } = await db.query(
    `INSERT INTO stock_price_quotes (
      stock_item_id, provider, query_used, found_title, found_price,
      original_price, is_promotion, discount_pct, source_url, applied_to_cost
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
    RETURNING *`,
    [
      stockItem.id,
      quote.provider,
      quote.queryUsed,
      quote.foundTitle,
      quote.foundPrice,
      quote.originalPrice,
      quote.isPromotion,
      quote.discountPct,
      quote.sourceUrl,
      Boolean(applyToCost),
    ]
  );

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
     WHERE id = $10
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
      }
    );
  } else if (quote.isPromotion && !applyToCost) {
    // Even before applying, if a promotion is detected on the network, generate a preview suggestion
    // based on the promotional cost if it differs meaningfully from current unit_cost
    suggestions = await generateSuggestionsForStockChange(
      db,
      stockItem.id,
      previousCost,
      quote.foundPrice,
      {
        isPromotion: true,
        stockItemName: `${stockItem.name} (Cotação promocional na rede)`,
      }
    );
  }

  return {
    stockItem: updatedRows[0],
    quote: quoteRows[0],
    suggestions,
  };
}

/**
 * Run batch network checks for all stock items with auto_search_enabled = true.
 */
export async function runBatchNetworkPriceCheck(db, options = {}, fetcher = globalThis.fetch) {
  const { rows: items } = await db.query(
    `SELECT * FROM stock_items
     WHERE auto_search_enabled = TRUE
       AND (COALESCE(network_search_query, '') <> '' OR COALESCE(network_source_url, '') <> '')
     ORDER BY id`
  );

  const results = [];
  for (const item of items) {
    try {
      const res = await checkAndSaveStockItemPrice(db, item.id, options, fetcher);
      results.push({
        stockItemId: item.id,
        name: item.name,
        success: true,
        quote: res.quote,
        suggestionsCount: res.suggestions.length,
      });
    } catch (err) {
      results.push({
        stockItemId: item.id,
        name: item.name,
        success: false,
        error: err.message,
      });
    }
  }
  return results;
}
