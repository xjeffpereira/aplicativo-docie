import assert from 'node:assert/strict';
import test from 'node:test';

import { validateEnv } from '../src/config/env.js';
import {
  clearMemoryIntegrationCache,
  fetchWithPolicy,
  getCircuitBreakerState,
  maskCepForLog,
  maskEmailForLog,
  resetCircuitBreakers,
  sanitizeIntegrationMeta,
} from '../src/services/integrations/integrationCore.js';
import { lookupCep, normalizeCep } from '../src/services/integrations/postalCodeProvider.js';
import {
  BRAZIL_STATES,
  listMunicipalitiesByUf,
} from '../src/services/integrations/ibgeLocationProvider.js';
import {
  buildOrderEmailContent,
  dispatchOrderLifecycleEmail,
  sendTransactionalEmail,
} from '../src/services/integrations/emailProvider.js';
import {
  IMAGE_STORAGE_COMPARISON,
  computeCloudinarySignature,
  parseBase64ImageDataUrl,
  sanitizeCloudinaryFolder,
  uploadImageWithAdapter,
} from '../src/services/integrations/imageStorageProvider.js';

const TINY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

test('ViaCEP adapter validates CEP, matches tenant service area, caches responses, and opens circuit on faults', async () => {
  clearMemoryIntegrationCache();
  resetCircuitBreakers();

  assert.equal(normalizeCep('05435-030'), '05435030');
  assert.equal(normalizeCep('1234'), null);

  let fetchCalls = 0;
  const fakeDb = {
    async query(sql) {
      if (String(sql).includes('FROM service_areas')) {
        return {
          rows: [{ id: 10, neighborhood: 'Vila Madalena', city: 'São Paulo', delivery_fee: 10 }],
        };
      }
      return { rows: [] };
    },
  };

  await assert.rejects(
    () => lookupCep(fakeDb, 'abc', { fetcher: async () => { fetchCalls += 1; } }),
    (err) => err.status === 400 && err.code === 'INVALID_CEP'
  );
  assert.equal(fetchCalls, 0);

  const mockFetcher = async (url) => {
    fetchCalls += 1;
    if (String(url).includes('/05435030/json')) {
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify({
            cep: '05435-030',
            logradouro: 'Rua Purpurina',
            complemento: '',
            bairro: 'Vila Madalena',
            localidade: 'São Paulo',
            uf: 'SP',
            ibge: '3550308',
          });
        },
      };
    }
    return {
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify({ erro: true });
      },
    };
  };

  const first = await lookupCep(fakeDb, '05435-030', { tenantId: 1, fetcher: mockFetcher });
  assert.equal(first.found, true);
  assert.equal(first.street, 'Rua Purpurina');
  assert.equal(first.matchedServiceAreaId, 10);
  assert.equal(first.cached, false);
  assert.equal(fetchCalls, 1);

  const second = await lookupCep(fakeDb, '05435030', { tenantId: 1, fetcher: mockFetcher });
  assert.equal(second.found, true);
  assert.equal(second.cached, true);
  assert.equal(second.matchedServiceAreaId, 10);
  assert.equal(fetchCalls, 1);

  const notFound = await lookupCep(fakeDb, '99999999', { tenantId: 1, fetcher: mockFetcher });
  assert.equal(notFound.found, false);
  assert.equal(notFound.manualFallback, true);
  assert.equal(notFound.unavailable, false);

  // Trigger 5 transient failures to open VIACEP circuit breaker
  let failingCalls = 0;
  const failingFetcher = async () => {
    failingCalls += 1;
    return { ok: false, status: 503, async text() { return 'Unavailable'; } };
  };
  for (let i = 0; i < 5; i += 1) {
    const cep = `0100100${i}`;
    const res = await lookupCep(fakeDb, cep, {
      config: { externalHttpMaxRetries: 0 },
      fetcher: failingFetcher,
    });
    assert.equal(res.unavailable, true);
    assert.equal(res.manualFallback, true);
  }
  assert.equal(getCircuitBreakerState('VIACEP').state, 'OPEN');

  const callsWhenOpen = failingCalls;
  const openRes = await lookupCep(fakeDb, '01001009', { fetcher: failingFetcher });
  assert.equal(openRes.unavailable, true);
  assert.equal(openRes.manualFallback, true);
  assert.equal(failingCalls, callsWhenOpen);
  resetCircuitBreakers();
});

test('IBGE location adapter serves 27 static states, caches municipalities, and falls back gracefully', async () => {
  clearMemoryIntegrationCache();
  resetCircuitBreakers();

  assert.equal(BRAZIL_STATES.length, 27);
  await assert.rejects(
    () => listMunicipalitiesByUf(null, 'ZZ'),
    (err) => err.status === 400 && err.code === 'INVALID_UF'
  );

  let ibgeFetches = 0;
  const fetcher = async (url) => {
    ibgeFetches += 1;
    if (String(url).includes('/SP/')) {
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify([
            { id: 3509502, nome: 'Campinas' },
            { id: 3550308, nome: 'São Paulo' },
          ]);
        },
      };
    }
    return { ok: false, status: 500, async text() { return 'Error'; } };
  };

  const sp1 = await listMunicipalitiesByUf(null, 'sp', { fetcher });
  assert.equal(sp1.uf, 'SP');
  assert.equal(sp1.municipalities.length, 2);
  assert.equal(sp1.cached, false);

  const sp2 = await listMunicipalitiesByUf(null, 'SP', { fetcher });
  assert.equal(sp2.cached, true);
  assert.equal(ibgeFetches, 1);

  const rjFail = await listMunicipalitiesByUf(null, 'RJ', {
    config: { externalHttpMaxRetries: 0 },
    fetcher,
  });
  assert.equal(rjFail.unavailable, true);
  assert.equal(rjFail.manualFallback, true);
  assert.deepEqual(rjFail.municipalities, []);
});

test('Resend email adapter respects unconfigured skip, quota guard, idempotency key, and PII masking', async () => {
  resetCircuitBreakers();
  assert.equal(maskEmailForLog('cliente.vip@docie.com.br'), 'c***@docie.com.br');
  assert.equal(maskCepForLog('05435030'), '05435-***');

  const cleanMeta = sanitizeIntegrationMeta({
    api_key: 're_secret_123',
    to: 'raw@email.com',
    note: 'Bearer secretToken99 enviado para user@domain.com',
  });
  assert.equal(cleanMeta.api_key, '[REDACTED]');
  assert.equal(cleanMeta.to, '[REDACTED]');
  assert.equal(cleanMeta.note.includes('secretToken99'), false);
  assert.equal(cleanMeta.note.includes('user@domain.com'), false);

  const logged = [];
  const fakeDb = {
    dailyCount: 0,
    async query(sql, params) {
      if (String(sql).includes('FROM external_integration_logs')) {
        return { rows: [{ daily_used: this.dailyCount, monthly_used: this.dailyCount }] };
      }
      if (String(sql).includes('INSERT INTO external_integration_logs')) {
        logged.push({ status: params[3], meta: JSON.parse(params[8]) });
      }
      return { rows: [] };
    },
  };

  let fetchCalls = 0;
  const unconfRes = await sendTransactionalEmail(
    fakeDb,
    { to: 'cliente@exemplo.com', subject: 'Teste', html: '<p>Oi</p>', text: 'Oi', templateType: 'ORDER_CREATED' },
    { config: { emailProvider: 'RESEND', resendApiKey: '', emailFrom: '' }, fetcher: async () => { fetchCalls += 1; } }
  );
  assert.equal(unconfRes.sent, false);
  assert.equal(unconfRes.skipped, true);
  assert.equal(unconfRes.reason, 'unconfigured');
  assert.equal(fetchCalls, 0);

  const sentHeaders = [];
  const mailRes = await sendTransactionalEmail(
    fakeDb,
    {
      tenantId: 1,
      to: 'Cliente@Exemplo.com',
      ...buildOrderEmailContent({
        eventType: 'ORDER_CREATED',
        order: { order_code: 'DOC-TEST1', total: 89.9, status: 'PENDENTE' },
        storeName: 'Dociê',
        appPublicUrl: 'https://docie.web.app',
      }),
      idempotencyKey: 'docie-mail-1-ORDER_CREATED-DOC-TEST1',
      templateType: 'ORDER_CREATED',
      orderCode: 'DOC-TEST1',
    },
    {
      config: {
        emailProvider: 'RESEND',
        resendApiKey: 're_test_key',
        emailFrom: 'Dociê <pedidos@docie.com.br>',
        resendDailyQuotaLimit: 100,
        resendMonthlyQuotaLimit: 3000,
      },
      fetcher: async (url, init) => {
        fetchCalls += 1;
        sentHeaders.push({ url, headers: init.headers });
        return { ok: true, status: 200, async text() { return JSON.stringify({ id: 'msg_123' }); } };
      },
    }
  );
  assert.equal(mailRes.sent, true);
  assert.equal(mailRes.messageId, 'msg_123');
  assert.equal(sentHeaders[0].headers['Idempotency-Key'], 'docie-mail-1-ORDER_CREATED-DOC-TEST1');
  assert.equal(logged[logged.length - 1].meta.recipientMasked, 'c***@exemplo.com');

  // Exceeding daily quota blocks send before hitting Resend API
  fakeDb.dailyCount = 100;
  const quotaRes = await sendTransactionalEmail(
    fakeDb,
    { to: 'cliente@exemplo.com', subject: 'Teste', html: '<p>Oi</p>', text: 'Oi', templateType: 'ORDER_CREATED' },
    {
      config: {
        emailProvider: 'RESEND',
        resendApiKey: 're_test_key',
        emailFrom: 'Dociê <pedidos@docie.com.br>',
        resendDailyQuotaLimit: 100,
      },
      fetcher: async () => {
        fetchCalls += 1;
        return { ok: true, status: 200, async text() { return '{}'; } };
      },
    }
  );
  assert.equal(quotaRes.sent, false);
  assert.equal(quotaRes.reason, 'quota_exceeded');
  assert.equal(fetchCalls, 1);
});

test('ImageStorageProvider signs Cloudinary uploads, falls back to LOCAL_PG on outage, and validates production env', async () => {
  resetCircuitBreakers();
  assert.equal(IMAGE_STORAGE_COMPARISON.recommendedDefault, 'LOCAL_PG');
  assert.equal(
    computeCloudinarySignature({ folder: 'docie-menu', public_id: 'img1', timestamp: 1700000000 }, 'mysecret'),
    computeCloudinarySignature({ timestamp: 1700000000, public_id: 'img1', folder: 'docie-menu' }, 'mysecret')
  );

  const savedPg = [];
  const fakeDb = {
    async query(sql, params) {
      if (String(sql).startsWith('INSERT INTO uploaded_images')) {
        savedPg.push(params[0]);
      }
      return { rows: [] };
    },
  };

  const cloudOk = await uploadImageWithAdapter(fakeDb, {
    dataUrl: TINY_PNG,
    tenantId: 2,
    disableLocalUploads: true,
    config: {
      imageStorageProvider: 'CLOUDINARY',
      cloudinaryCloudName: 'docie-demo',
      cloudinaryApiKey: 'key_123',
      cloudinaryApiSecret: 'sec_123',
    },
    fetcher: async () => ({
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify({ secure_url: 'https://res.cloudinary.com/docie-demo/image/upload/v1/docie-menu/x.png', format: 'png' });
      },
    }),
  });
  assert.equal(cloudOk.provider, 'CLOUDINARY');
  assert.equal(cloudOk.fallbackUsed, false);
  assert.match(cloudOk.url, /^https:\/\/res\.cloudinary\.com/);

  // Cloudinary outage falls back cleanly to LOCAL_PG
  const cloudFallback = await uploadImageWithAdapter(fakeDb, {
    dataUrl: TINY_PNG,
    tenantId: 2,
    disableLocalUploads: true,
    config: {
      imageStorageProvider: 'CLOUDINARY',
      cloudinaryCloudName: 'docie-demo',
      cloudinaryApiKey: 'key_123',
      cloudinaryApiSecret: 'sec_123',
      imageStorageFallbackLocal: true,
      externalHttpMaxRetries: 0,
    },
    fetcher: async () => ({ ok: false, status: 502, async text() { return 'Bad Gateway'; } }),
  });
  assert.equal(cloudFallback.provider, 'LOCAL_PG');
  assert.equal(cloudFallback.fallbackUsed, true);
  assert.match(cloudFallback.url, /^\/api\/uploads\/menu-/);
  assert.equal(savedPg.length, 1);

  // Env validation for storage and email providers in production
  const baseProd = {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://user:pass@db.example.com/docie?sslmode=require',
    JWT_SECRET: 'super-secure-jwt-secret-with-32-plus-chars',
    CORS_ORIGIN: 'https://docie.web.app',
  };
  assert.throws(
    () => validateEnv({ ...baseProd, IMAGE_STORAGE_PROVIDER: 'CLOUDINARY' }),
    /CLOUDINARY_CLOUD_NAME/
  );
  assert.throws(
    () => validateEnv({ ...baseProd, RESEND_API_KEY: 're_prod_123' }),
    /EMAIL_FROM/
  );
});

test('Phase 6 Hardening Regressions: exact neighborhood/city match, magic bytes, no-retry without Idempotency-Key, HALF_OPEN single-probe, and async dispatch', async () => {
  clearMemoryIntegrationCache();
  resetCircuitBreakers();

  // 1. ViaCEP matching refuses substring neighborhoods and different cities
  const areaDb = {
    async query(sql) {
      if (String(sql).includes('FROM service_areas')) {
        return {
          rows: [
            { id: 1, neighborhood: 'Vila Nova', city: 'São Paulo', delivery_fee: 10 },
            { id: 2, neighborhood: 'Centro', city: 'São Paulo', delivery_fee: 8 },
          ],
        };
      }
      return { rows: [] };
    },
  };

  const subRes = await lookupCep(areaDb, '02555-000', {
    tenantId: 1,
    fetcher: async () => ({
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify({
          cep: '02555-000',
          logradouro: 'Av Imirim',
          bairro: 'Vila Nova Cachoeirinha',
          localidade: 'São Paulo',
          uf: 'SP',
        });
      },
    }),
  });
  assert.equal(subRes.matchedServiceAreaId, null);
  assert.equal(subRes.outsideServiceArea, true);

  const cityMismatchRes = await lookupCep(areaDb, '13010-000', {
    tenantId: 1,
    fetcher: async () => ({
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify({
          cep: '13010-000',
          logradouro: 'Rua Barão de Jaguara',
          bairro: 'Centro',
          localidade: 'Campinas',
          uf: 'SP',
        });
      },
    }),
  });
  assert.equal(cityMismatchRes.matchedServiceAreaId, null);
  assert.equal(cityMismatchRes.outsideServiceArea, true);

  // 2. Binary magic bytes & folder sanitization
  const fakePngDataUrl = `data:image/png;base64,${Buffer.from('<svg><script>alert(1)</script></svg>').toString('base64')}`;
  assert.throws(
    () => parseBase64ImageDataUrl(fakePngDataUrl),
    (err) => err.status === 400 && err.code === 'VALIDATION_ERROR'
  );
  assert.equal(sanitizeCloudinaryFolder('../evil/folder!@#'), 'evil/folder');

  // 3. No retry on POST /emails without Idempotency-Key
  let emailAttemptsWithoutKey = 0;
  const resNoRetry = await sendTransactionalEmail(
    null,
    { to: 'a@b.com', subject: 'Teste', html: '<p>Hi</p>', text: 'Hi', templateType: 'TEST_EMAIL' },
    {
      config: {
        emailProvider: 'RESEND',
        resendApiKey: 're_test_123',
        emailFrom: 'Dociê <no-reply@docie.com.br>',
        externalHttpMaxRetries: 2,
      },
      fetcher: async () => {
        emailAttemptsWithoutKey += 1;
        return { ok: false, status: 503, async text() { return 'Unavailable'; } };
      },
    }
  );
  assert.equal(resNoRetry.sent, false);
  assert.equal(emailAttemptsWithoutKey, 1);

  // 4. Async lifecycle dispatch returns immediately when awaitNotifications is false
  let slowResendStarted = false;
  const t0 = Date.now();
  const dispatchRes = await dispatchOrderLifecycleEmail(
    null,
    {
      eventType: 'ORDER_CREATED',
      order: { order_code: 'DOC-ASYNC1', total: 50, status: 'PENDENTE', customer_email: 'c@exemplo.com' },
      tenantId: 1,
    },
    {
      config: {
        emailProvider: 'RESEND',
        resendApiKey: 're_test_123',
        emailFrom: 'Dociê <no-reply@docie.com.br>',
        awaitNotifications: false,
      },
      fetcher: async () => {
        slowResendStarted = true;
        await new Promise((resolve) => setTimeout(resolve, 250));
        return { ok: true, status: 200, async text() { return '{"id":"slow_1"}'; } };
      },
    }
  );
  assert.deepEqual(dispatchRes, { queued: true });
  assert.equal(Date.now() - t0 < 80, true);
  assert.equal(slowResendStarted, true);
  await new Promise((resolve) => setTimeout(resolve, 270));

  // 5. HALF_OPEN single-probe guard prevents concurrent thundering herd
  resetCircuitBreakers();
  for (let i = 0; i < 5; i += 1) {
    await assert.rejects(() =>
      fetchWithPolicy('https://viacep.com.br/ws/01001000/json/', {}, {
        provider: 'PROBE_TEST',
        maxRetries: 0,
        fetcher: async () => ({ ok: false, status: 503, async text() { return ''; } }),
      })
    );
  }
  assert.equal(getCircuitBreakerState('PROBE_TEST').state, 'OPEN');

  const realNow = Date.now;
  let releaseProbe;
  const probeInFlight = new Promise((resolve) => {
    releaseProbe = resolve;
  });
  try {
    // Advance clock past 30s cooldown to transition breaker into HALF_OPEN
    const futureMs = realNow() + 35000;
    Date.now = () => futureMs;

    const p1 = fetchWithPolicy('https://viacep.com.br/ws/01001000/json/', {}, {
      provider: 'PROBE_TEST',
      maxRetries: 0,
      fetcher: async () => {
        await probeInFlight;
        return { ok: true, status: 200, async text() { return '{}'; } };
      },
    });
    const p2 = fetchWithPolicy('https://viacep.com.br/ws/01001000/json/', {}, {
      provider: 'PROBE_TEST',
      maxRetries: 0,
      fetcher: async () => ({ ok: true, status: 200, async text() { return '{}'; } }),
    });

    await assert.rejects(() => p2, (err) => err.code === 'CIRCUIT_OPEN');
    releaseProbe();
    const resP1 = await p1;
    assert.equal(resP1.ok, true);
    assert.equal(getCircuitBreakerState('PROBE_TEST').state, 'CLOSED');
  } finally {
    Date.now = realNow;
    resetCircuitBreakers();
  }
});
