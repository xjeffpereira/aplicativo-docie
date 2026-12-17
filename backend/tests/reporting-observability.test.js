import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';

import { createApp } from '../src/app.js';
import { createMetricsCollector } from '../src/middleware/observabilityMiddleware.js';
import {
  buildCsv,
  escapeCsvCell,
  resolvePeriodRange,
} from '../src/services/reportService.js';

const TEST_SECRET = 'unit-reporting-observability-secret-32-chars!';

test('resolvePeriodRange suporta presets today, 7d, 30d, 90d, all e intervalo customizado validado em America/Sao_Paulo (-03:00)', () => {
  const fixedNow = new Date('2026-12-17T15:30:00.000Z'); // 12:30 BRT (-03:00)

  const today = resolvePeriodRange({ preset: 'today', now: fixedNow });
  assert.equal(today.preset, 'today');
  assert.equal(today.isAllTime, false);
  assert.equal(today.fromIso, '2026-12-17T03:00:00.000Z');
  assert.equal(today.toIso, '2026-12-18T02:59:59.999Z');

  // Pedido as 01:00 UTC do dia 18 ainda pertence ao dia 17 em -03:00 (22:00 BRT)
  const lateBrNow = new Date('2026-12-18T01:00:00.000Z');
  const todayLateBr = resolvePeriodRange({ preset: 'today', now: lateBrNow });
  assert.equal(todayLateBr.fromIso, '2026-12-17T03:00:00.000Z');
  assert.equal(todayLateBr.toIso, '2026-12-18T02:59:59.999Z');

  const seven = resolvePeriodRange({ preset: '7d', now: fixedNow });
  assert.equal(seven.preset, '7d');
  assert.equal(seven.fromIso, '2026-12-11T03:00:00.000Z');
  assert.equal(seven.toIso, '2026-12-18T02:59:59.999Z');

  const all = resolvePeriodRange({ preset: 'all', now: fixedNow });
  assert.equal(all.preset, 'all');
  assert.equal(all.isAllTime, true);
  assert.equal(all.fromIso, null);
  assert.equal(all.toIso, null);

  const custom = resolvePeriodRange({ from: '2026-12-01', to: '2026-12-10', now: fixedNow });
  assert.equal(custom.preset, 'custom');
  assert.equal(custom.fromIso, '2026-12-01T03:00:00.000Z');
  assert.equal(custom.toIso, '2026-12-11T02:59:59.999Z');

  assert.throws(
    () => resolvePeriodRange({ from: '2026-12-15', to: '2026-12-10', now: fixedNow }),
    (err) => err.status === 400 && err.code === 'INVALID_PERIOD'
  );
  assert.throws(
    () => resolvePeriodRange({ from: '2024-01-01', to: '2026-12-10', now: fixedNow }),
    (err) => err.status === 400 && err.code === 'INVALID_PERIOD'
  );
  assert.throws(
    () => resolvePeriodRange({ preset: 'invalid-preset', now: fixedNow }),
    (err) => err.status === 400 && err.code === 'INVALID_PERIOD'
  );
});

test('escapeCsvCell e buildCsv aplicam BOM UTF-8, escaping RFC-4180 e neutralizam formula injection inclusive com espacos iniciais', () => {
  assert.equal(escapeCsvCell('=cmd|calc!A0'), "'=cmd|calc!A0");
  assert.equal(escapeCsvCell('  =1+1'), "'  =1+1");
  assert.equal(escapeCsvCell('  +SUM(A1:A2)'), "'  +SUM(A1:A2)");
  assert.equal(escapeCsvCell('+SUM(A1:A2)'), "'+SUM(A1:A2)");
  assert.equal(escapeCsvCell('@IMPORTXML()'), "'@IMPORTXML()");
  assert.equal(escapeCsvCell('-cmd'), "'-cmd");
  assert.equal(escapeCsvCell('-12.50'), '-12.50');
  assert.equal(escapeCsvCell('Bolo, "Especial"'), '"Bolo, ""Especial"""');

  const csv = buildCsv(['produto', 'preco', 'formula'], [
    ['Torta de Morango', 120.5, '=2+2'],
  ]);
  assert.equal(csv.startsWith('\uFEFFproduto,preco,formula\r\n'), true);
  assert.equal(csv.includes("Torta de Morango,120.5,'=2+2\r\n"), true);
});

test('createMetricsCollector calcula percentis p50/p95/p99, isola por tenant e normaliza rotas respeitando limites', () => {
  const collector = createMetricsCollector({ maxSamples: 5, maxRecentErrors: 2, maxRoutes: 3 });

  collector.record({ tenantId: 10, method: 'GET', path: '/api/v1/orders/track/DOC-2026-1001', statusCode: 200, durationMs: 10 });
  collector.record({ tenantId: 10, method: 'GET', path: '/api/v1/orders/track/DOC-2026-1002', statusCode: 200, durationMs: 20 });
  collector.record({ tenantId: 10, method: 'GET', path: '/api/v1/admin/orders/42', statusCode: 200, durationMs: 30 });
  collector.record({ tenantId: 10, method: 'POST', path: '/api/v1/orders', statusCode: 400, durationMs: 40 });
  collector.record({ tenantId: 10, method: 'POST', path: '/api/v1/admin/payments/9/refund', statusCode: 502, durationMs: 50, requestId: 'req-1' });
  collector.record({ tenantId: 10, method: 'POST', path: '/api/v1/admin/payments/10/refund', statusCode: 500, durationMs: 100, requestId: 'req-2' });
  collector.record({ tenantId: 10, method: 'POST', path: '/api/v1/admin/payments/11/refund', statusCode: 503, durationMs: 200, requestId: 'req-3' });
  collector.record({ tenantId: 20, method: 'GET', path: '/api/v1/admin/orders', statusCode: 200, durationMs: 5, requestId: 'req-t20' });

  const snapGlobal = collector.snapshot();
  assert.equal(snapGlobal.totalRequests, 8);

  const snapT10 = collector.snapshot({ tenantId: 10 });
  assert.equal(snapT10.totalRequests, 7);
  assert.equal(snapT10.statusBuckets['2xx'], 3);
  assert.equal(snapT10.statusBuckets['4xx'], 1);
  assert.equal(snapT10.statusBuckets['5xx'], 3);
  assert.equal(snapT10.errorCount, 3);
  assert.equal(snapT10.sampleSize, 5); // ring buffer limitado a 5 amostras mais recentes
  assert.equal(snapT10.latencyMs.max, 200);
  assert.equal(snapT10.latencyMs.p50, 50);
  assert.equal(snapT10.latencyMs.p95, 200);
  assert.equal(snapT10.recentErrors.length, 2);
  assert.equal(snapT10.recentErrors[0].requestId, 'req-3');
  assert.equal(snapT10.recentErrors[0].path, '/api/v1/admin/payments/:id/refund');
  assert.equal(
    snapT10.topRoutes.some((r) => r.route === 'POST /api/v1/admin/payments/:id/refund' && r.count === 3),
    true
  );

  const snapT20 = collector.snapshot({ tenantId: 20 });
  assert.equal(snapT20.totalRequests, 1);
  assert.equal(snapT20.errorCount, 0);
  assert.equal(snapT20.recentErrors.length, 0);
  assert.equal(
    snapT20.topRoutes.some((r) => r.route.includes('/payments')),
    false
  );
});

test('Health checks /health, /health/live e /health/ready respondem 200 saudável e 503 degradado sem expor erro interno', async (t) => {
  let dbHealthy = true;
  const mockDb = {
    async query(sql) {
      if (String(sql).includes('SELECT 1')) {
        if (!dbHealthy) throw new Error('internal secret DB string postgresql://user:pass@host/db');
        return { rows: [{ '?column?': 1 }] };
      }
      return { rows: [] };
    },
  };

  const app = createApp(mockDb, {
    config: { jwtSecret: TEST_SECRET, jwtTtlSeconds: 3600, isProduction: false },
    rateLimits: { enabled: false },
    disableLocalUploads: true,
    disableRequestLogs: true,
  });

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  const [healthRes, liveRes, readyRes] = await Promise.all([
    fetch(`${baseUrl}/api/v1/health`),
    fetch(`${baseUrl}/api/v1/health/live`),
    fetch(`${baseUrl}/api/v1/health/ready`),
  ]);
  assert.equal(healthRes.status, 200);
  assert.equal(liveRes.status, 200);
  assert.equal(readyRes.status, 200);

  const healthBody = await healthRes.json();
  assert.deepEqual(healthBody, { ok: true, database: 'connected' });
  const readyBody = await readyRes.json();
  assert.equal(readyBody.ok, true);
  assert.equal(readyBody.database, 'connected');
  assert.equal(typeof readyBody.dbLatencyMs, 'number');
  assert.equal(typeof readyBody.uptimeSeconds, 'number');
  assert.ok(healthRes.headers.get('x-request-id'));

  dbHealthy = false;
  const degradedRes = await fetch(`${baseUrl}/api/v1/health/ready`);
  assert.equal(degradedRes.status, 503);
  const degradedText = await degradedRes.text();
  assert.equal(degradedText.includes('postgresql://'), false);
  const degradedBody = JSON.parse(degradedText);
  assert.equal(degradedBody.ok, false);
  assert.equal(degradedBody.database, 'unavailable');

  // Liveness continua respondendo 200 mesmo com banco indisponível
  const liveDuringOutage = await fetch(`${baseUrl}/api/v1/health/live`);
  assert.equal(liveDuringOutage.status, 200);
});
