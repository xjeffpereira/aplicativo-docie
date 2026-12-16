import { createApp } from './app.js';
import { validateEnv } from './config/env.js';
import { defaultPool } from './db/pool.js';
import { runSeed } from './db/seed.js';
import { logEvent } from './middleware/observabilityMiddleware.js';
import { runBatchNetworkPriceCheck } from './services/priceSearchService.js';

async function bootstrap() {
  let config;
  try {
    config = validateEnv(process.env);
  } catch (err) {
    logEvent('error', 'Falha na validação de configuração no startup', { error: err.message });
    process.exit(1);
  }

  try {
    await defaultPool.query('SELECT 1');
    if (!config.isProduction || config.seedOnStartup) {
      await runSeed(defaultPool);
      logEvent('info', 'Banco PostgreSQL conectado, migrado e populado.');
    } else {
      logEvent('info', 'Banco PostgreSQL conectado (seed automático desabilitado em produção).');
    }
  } catch (err) {
    logEvent('error', 'Falha ao conectar ao PostgreSQL no startup', {
      errorName: err.name,
      errorCode: err.code,
    });
    process.exit(1);
  }

  const app = createApp(defaultPool, { config });

  app.listen(config.port, '0.0.0.0', () => {
    logEvent('info', 'API Dociê Gestão iniciada', { port: config.port, env: config.nodeEnv });
  });

  if (config.autoPriceCheckMinutes > 0) {
    const intervalMs = config.autoPriceCheckMinutes * 60 * 1000;
    logEvent('info', 'Busca automática na rede agendada', {
      intervalMinutes: config.autoPriceCheckMinutes,
    });
    setInterval(async () => {
      try {
        await runBatchNetworkPriceCheck(defaultPool, { applyToCost: false });
      } catch (err) {
        logEvent('error', 'Erro na varredura automática de preços', {
          errorName: err.name,
          errorCode: err.code,
        });
      }
    }, intervalMs);
  }
}

bootstrap();
