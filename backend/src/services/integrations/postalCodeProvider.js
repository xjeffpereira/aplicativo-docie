import {
  fetchWithPolicy,
  getCachedIntegrationValue,
  maskCepForLog,
  recordExternalIntegrationLog,
  setCachedIntegrationValue,
} from './integrationCore.js';

const VIACEP_TTL_FOUND_SECONDS = 7 * 24 * 60 * 60;
const VIACEP_TTL_NOT_FOUND_SECONDS = 60 * 60;

export function normalizeCep(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  return /^\d{8}$/.test(digits) ? digits : null;
}

export function formatCep(digits) {
  const clean = normalizeCep(digits);
  if (!clean) return String(digits || '');
  return `${clean.slice(0, 5)}-${clean.slice(5)}`;
}

export function normalizeCompareText(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
}

async function matchTenantServiceArea(db, tenantId, neighborhood, city) {
  if (!db?.query) {
    return { matchedServiceAreaId: null, matchedServiceAreaName: null, outsideServiceArea: false };
  }
  try {
    const { rows } = await db.query(
      `SELECT id, neighborhood, city, delivery_fee, estimated_minutes
       FROM service_areas
       WHERE tenant_id = $1 AND active = TRUE
       ORDER BY id ASC`,
      [tenantId]
    );
    if (rows.length === 0) {
      return { matchedServiceAreaId: null, matchedServiceAreaName: null, outsideServiceArea: false };
    }
    const normNeighborhood = normalizeCompareText(neighborhood);
    const normCity = normalizeCompareText(city);
    if (!normNeighborhood) {
      return { matchedServiceAreaId: null, matchedServiceAreaName: null, outsideServiceArea: false };
    }

    const exact = rows.find((area) => {
      const aNeigh = normalizeCompareText(area.neighborhood);
      const aCity = normalizeCompareText(area.city);
      const sameNeighborhood = aNeigh === normNeighborhood;
      const cityCompatible = !normCity || !aCity || aCity === normCity;
      return sameNeighborhood && cityCompatible;
    });

    if (exact) {
      return {
        matchedServiceAreaId: exact.id,
        matchedServiceAreaName: exact.neighborhood,
        outsideServiceArea: false,
      };
    }

    return {
      matchedServiceAreaId: null,
      matchedServiceAreaName: null,
      outsideServiceArea: true,
    };
  } catch {
    return { matchedServiceAreaId: null, matchedServiceAreaName: null, outsideServiceArea: false };
  }
}

export function createViaCepProvider(config = {}) {
  return {
    provider: 'VIACEP',
    async fetchCep(cleanCep, fetcher = globalThis.fetch) {
      const result = await fetchWithPolicy(
        `https://viacep.com.br/ws/${cleanCep}/json/`,
        {
          method: 'GET',
          headers: { Accept: 'application/json' },
        },
        {
          provider: 'VIACEP',
          timeoutMs: config.externalHttpTimeoutMs || 4500,
          maxRetries: config.externalHttpMaxRetries ?? 1,
          fetcher,
        }
      );

      if (!result.ok || !result.json || typeof result.json !== 'object') {
        const err = new Error(`Resposta inválida do ViaCEP (HTTP ${result.status}).`);
        err.code = result.status === 400 ? 'INVALID_CEP' : 'VIACEP_INVALID_RESPONSE';
        err.httpStatus = result.status;
        throw err;
      }

      if (result.json.erro === true || result.json.erro === 'true') {
        return {
          found: false,
          address: null,
          durationMs: result.durationMs,
          httpStatus: result.status,
        };
      }

      return {
        found: true,
        address: {
          street: String(result.json.logradouro || '').trim(),
          complement: String(result.json.complemento || '').trim(),
          neighborhood: String(result.json.bairro || '').trim(),
          city: String(result.json.localidade || '').trim(),
          state: String(result.json.uf || '').trim().toUpperCase(),
          ibgeCode: String(result.json.ibge || '').trim(),
        },
        durationMs: result.durationMs,
        httpStatus: result.status,
      };
    },
  };
}

export function getPostalCodeProvider(providerName = 'VIACEP', config = {}) {
  const normalized = String(providerName || 'VIACEP')
    .trim()
    .toUpperCase()
    .replace(/-/g, '_');
  if (normalized === 'VIACEP') {
    return createViaCepProvider(config);
  }
  const err = new Error(`Provedor de CEP não suportado: ${normalized}`);
  err.status = 400;
  err.code = 'POSTAL_CODE_PROVIDER_UNSUPPORTED';
  throw err;
}

export async function lookupCep(
  db,
  rawCep,
  { tenantId = 1, config = {}, fetcher = globalThis.fetch } = {}
) {
  const adapter = getPostalCodeProvider(config.postalCodeProvider || 'VIACEP', config);
  const cleanCep = normalizeCep(rawCep);
  if (!cleanCep) {
    const err = new Error('Informe um CEP válido com 8 dígitos numéricos.');
    err.status = 400;
    err.code = 'INVALID_CEP';
    throw err;
  }

  const formattedCep = formatCep(cleanCep);
  const cacheKey = `viacep:${cleanCep}`;
  const cached = await getCachedIntegrationValue(db, cacheKey);

  if (cached) {
    const areaMatch = cached.found
      ? await matchTenantServiceArea(db, tenantId, cached.neighborhood, cached.city)
      : { matchedServiceAreaId: null, matchedServiceAreaName: null, outsideServiceArea: false };

    await recordExternalIntegrationLog(db, {
      tenantId,
      provider: 'VIACEP',
      operation: 'LOOKUP_CEP',
      status: 'CACHE_HIT',
      httpStatus: 200,
      durationMs: 0,
      cacheHit: true,
      meta: { cepPrefix: maskCepForLog(cleanCep), found: Boolean(cached.found) },
    });

    return {
      provider: adapter.provider,
      cep: cleanCep,
      formattedCep,
      found: Boolean(cached.found),
      unavailable: false,
      manualFallback: !cached.found,
      cached: true,
      street: cached.street || '',
      complement: cached.complement || '',
      neighborhood: cached.neighborhood || '',
      city: cached.city || '',
      state: cached.state || '',
      ibgeCode: cached.ibgeCode || '',
      ...areaMatch,
    };
  }

  try {
    const res = await adapter.fetchCep(cleanCep, fetcher);
    if (!res.found) {
      await setCachedIntegrationValue(db, {
        cacheKey,
        provider: 'VIACEP',
        value: { found: false },
        ttlSeconds: VIACEP_TTL_NOT_FOUND_SECONDS,
      });
      await recordExternalIntegrationLog(db, {
        tenantId,
        provider: 'VIACEP',
        operation: 'LOOKUP_CEP',
        status: 'SUCCESS',
        httpStatus: res.httpStatus,
        durationMs: res.durationMs,
        cacheHit: false,
        meta: { cepPrefix: maskCepForLog(cleanCep), found: false },
      });
      return {
        provider: 'VIACEP',
        cep: cleanCep,
        formattedCep,
        found: false,
        unavailable: false,
        manualFallback: true,
        cached: false,
        street: '',
        complement: '',
        neighborhood: '',
        city: '',
        state: '',
        ibgeCode: '',
        matchedServiceAreaId: null,
        matchedServiceAreaName: null,
        outsideServiceArea: false,
      };
    }

    await setCachedIntegrationValue(db, {
      cacheKey,
      provider: 'VIACEP',
      value: { found: true, ...res.address },
      ttlSeconds: VIACEP_TTL_FOUND_SECONDS,
    });

    const areaMatch = await matchTenantServiceArea(
      db,
      tenantId,
      res.address.neighborhood,
      res.address.city
    );

    await recordExternalIntegrationLog(db, {
      tenantId,
      provider: 'VIACEP',
      operation: 'LOOKUP_CEP',
      status: 'SUCCESS',
      httpStatus: res.httpStatus,
      durationMs: res.durationMs,
      cacheHit: false,
      meta: {
        cepPrefix: maskCepForLog(cleanCep),
        found: true,
        uf: res.address.state,
        city: res.address.city,
      },
    });

    return {
      provider: 'VIACEP',
      cep: cleanCep,
      formattedCep,
      found: true,
      unavailable: false,
      manualFallback: false,
      cached: false,
      ...res.address,
      ...areaMatch,
    };
  } catch (err) {
    const isCircuitOpen = err.code === 'CIRCUIT_OPEN';
    await recordExternalIntegrationLog(db, {
      tenantId,
      provider: 'VIACEP',
      operation: 'LOOKUP_CEP',
      status: isCircuitOpen ? 'CIRCUIT_OPEN' : 'FALLBACK',
      httpStatus: err.httpStatus || 503,
      durationMs: err.durationMs || 0,
      cacheHit: false,
      errorCode: err.code || 'VIACEP_UNAVAILABLE',
      meta: { cepPrefix: maskCepForLog(cleanCep) },
    });

    return {
      provider: 'VIACEP',
      cep: cleanCep,
      formattedCep,
      found: false,
      unavailable: true,
      manualFallback: true,
      cached: false,
      message: 'Consulta automática de CEP indisponível no momento. Preencha o endereço manualmente.',
      street: '',
      complement: '',
      neighborhood: '',
      city: '',
      state: '',
      ibgeCode: '',
      matchedServiceAreaId: null,
      matchedServiceAreaName: null,
      outsideServiceArea: false,
    };
  }
}
