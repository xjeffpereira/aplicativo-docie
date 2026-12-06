import { createApp } from './app.js';
import { env } from './config/env.js';
import { defaultPool } from './db/pool.js';
import { runSeed } from './db/seed.js';
import { runBatchNetworkPriceCheck } from './services/priceSearchService.js';

async function bootstrap() {
  try {
    await runSeed(defaultPool);
    console.log('Banco PostgreSQL conectado, migrado e pronto.');
  } catch (err) {
    console.error('Aviso ao inicializar banco PostgreSQL:', err.message);
  }

  const app = createApp(defaultPool);

  app.listen(env.port, '0.0.0.0', () => {
    console.log(`API Dociê Gestão rodando em http://0.0.0.0:${env.port}`);
  });

  if (env.autoPriceCheckMinutes > 0) {
    const intervalMs = env.autoPriceCheckMinutes * 60 * 1000;
    console.log(`Busca automática na rede agendada a cada ${env.autoPriceCheckMinutes} minuto(s).`);
    setInterval(async () => {
      try {
        await runBatchNetworkPriceCheck(defaultPool, { applyToCost: false });
      } catch (err) {
        console.error('Erro na varredura automática de preços:', err.message);
      }
    }, intervalMs);
  }
}

bootstrap();
