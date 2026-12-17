import {
  fetchWithPolicy,
  getCachedIntegrationValue,
  recordExternalIntegrationLog,
  setCachedIntegrationValue,
} from './integrationCore.js';

const IBGE_MUNICIPALITIES_TTL_SECONDS = 30 * 24 * 60 * 60;

export const BRAZIL_STATES = Object.freeze([
  { uf: 'AC', name: 'Acre', ibgeId: 12 },
  { uf: 'AL', name: 'Alagoas', ibgeId: 27 },
  { uf: 'AP', name: 'Amapá', ibgeId: 16 },
  { uf: 'AM', name: 'Amazonas', ibgeId: 13 },
  { uf: 'BA', name: 'Bahia', ibgeId: 29 },
  { uf: 'CE', name: 'Ceará', ibgeId: 23 },
  { uf: 'DF', name: 'Distrito Federal', ibgeId: 53 },
  { uf: 'ES', name: 'Espírito Santo', ibgeId: 32 },
  { uf: 'GO', name: 'Goiás', ibgeId: 52 },
  { uf: 'MA', name: 'Maranhão', ibgeId: 21 },
  { uf: 'MT', name: 'Mato Grosso', ibgeId: 51 },
  { uf: 'MS', name: 'Mato Grosso do Sul', ibgeId: 50 },
  { uf: 'MG', name: 'Minas Gerais', ibgeId: 31 },
  { uf: 'PA', name: 'Pará', ibgeId: 15 },
  { uf: 'PB', name: 'Paraíba', ibgeId: 25 },
  { uf: 'PR', name: 'Paraná', ibgeId: 41 },
  { uf: 'PE', name: 'Pernambuco', ibgeId: 26 },
  { uf: 'PI', name: 'Piauí', ibgeId: 22 },
  { uf: 'RJ', name: 'Rio de Janeiro', ibgeId: 33 },
  { uf: 'RN', name: 'Rio Grande do Norte', ibgeId: 24 },
  { uf: 'RS', name: 'Rio Grande do Sul', ibgeId: 43 },
  { uf: 'RO', name: 'Rondônia', ibgeId: 11 },
  { uf: 'RR', name: 'Roraima', ibgeId: 14 },
  { uf: 'SC', name: 'Santa Catarina', ibgeId: 42 },
  { uf: 'SP', name: 'São Paulo', ibgeId: 35 },
  { uf: 'SE', name: 'Sergipe', ibgeId: 28 },
  { uf: 'TO', name: 'Tocantins', ibgeId: 17 },
]);

const VALID_UF_SET = new Set(BRAZIL_STATES.map((s) => s.uf));

export function createIbgeLocationProvider(config = {}) {
  return {
    provider: 'IBGE',
    async fetchMunicipalities(uf, fetcher = globalThis.fetch) {
      const url = `https://servicodados.ibge.gov.br/api/v1/localidades/estados/${encodeURIComponent(uf)}/municipios?orderBy=nome`;
      const res = await fetchWithPolicy(
        url,
        { method: 'GET', headers: { Accept: 'application/json' } },
        {
          provider: 'IBGE',
          timeoutMs: config.externalHttpTimeoutMs || 4500,
          maxRetries: config.externalHttpMaxRetries ?? 1,
          fetcher,
        }
      );

      if (!res.ok || !Array.isArray(res.json)) {
        const err = new Error(`Resposta inválida da API IBGE (HTTP ${res.status}).`);
        err.code = 'IBGE_INVALID_RESPONSE';
        err.httpStatus = res.status;
        throw err;
      }

      return {
        municipalities: res.json
          .filter((item) => item && item.nome)
          .map((item) => ({
            id: String(item.id || ''),
            name: String(item.nome).trim(),
          })),
        durationMs: res.durationMs,
        httpStatus: res.status,
      };
    },
  };
}

export function getLocationProvider(providerName = 'IBGE', config = {}) {
  const normalized = String(providerName || 'IBGE')
    .trim()
    .toUpperCase()
    .replace(/-/g, '_');
  if (normalized === 'IBGE') {
    return createIbgeLocationProvider(config);
  }
  const err = new Error(`Provedor de localidades não suportado: ${normalized}`);
  err.status = 400;
  err.code = 'LOCATION_PROVIDER_UNSUPPORTED';
  throw err;
}

export async function listMunicipalitiesByUf(
  db,
  rawUf,
  { tenantId = 1, config = {}, fetcher = globalThis.fetch } = {}
) {
  const adapter = getLocationProvider(config.locationProvider || 'IBGE', config);
  const uf = String(rawUf || '').trim().toUpperCase();
  if (!VALID_UF_SET.has(uf)) {
    const err = new Error('UF inválida. Informe a sigla de um estado brasileiro (ex.: SP, RJ, MG).');
    err.status = 400;
    err.code = 'INVALID_UF';
    throw err;
  }

  const cacheKey = `ibge:municipios:${uf}`;
  const cached = await getCachedIntegrationValue(db, cacheKey);
  if (cached && Array.isArray(cached.municipalities)) {
    await recordExternalIntegrationLog(db, {
      tenantId,
      provider: 'IBGE',
      operation: 'LIST_MUNICIPALITIES',
      status: 'CACHE_HIT',
      httpStatus: 200,
      durationMs: 0,
      cacheHit: true,
      meta: { uf, count: cached.municipalities.length },
    });

    return {
      provider: adapter.provider,
      uf,
      municipalities: cached.municipalities,
      cached: true,
      unavailable: false,
      manualFallback: false,
    };
  }

  try {
    const res = await adapter.fetchMunicipalities(uf, fetcher);
    await setCachedIntegrationValue(db, {
      cacheKey,
      provider: 'IBGE',
      value: { uf, municipalities: res.municipalities },
      ttlSeconds: IBGE_MUNICIPALITIES_TTL_SECONDS,
    });

    await recordExternalIntegrationLog(db, {
      tenantId,
      provider: 'IBGE',
      operation: 'LIST_MUNICIPALITIES',
      status: 'SUCCESS',
      httpStatus: res.httpStatus,
      durationMs: res.durationMs,
      cacheHit: false,
      meta: { uf, count: res.municipalities.length },
    });

    return {
      provider: 'IBGE',
      uf,
      municipalities: res.municipalities,
      cached: false,
      unavailable: false,
      manualFallback: false,
    };
  } catch (err) {
    const isCircuitOpen = err.code === 'CIRCUIT_OPEN';
    await recordExternalIntegrationLog(db, {
      tenantId,
      provider: 'IBGE',
      operation: 'LIST_MUNICIPALITIES',
      status: isCircuitOpen ? 'CIRCUIT_OPEN' : 'FALLBACK',
      httpStatus: err.httpStatus || 503,
      durationMs: err.durationMs || 0,
      cacheHit: false,
      errorCode: err.code || 'IBGE_UNAVAILABLE',
      meta: { uf },
    });

    return {
      provider: 'IBGE',
      uf,
      municipalities: [],
      cached: false,
      unavailable: true,
      manualFallback: true,
      message: 'API do IBGE indisponível no momento. Digite o município manualmente.',
    };
  }
}
