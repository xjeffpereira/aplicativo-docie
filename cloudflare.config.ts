import { bindings, defineConfig } from 'cf/config';

export default defineConfig({
  accountId: '0bb4e940c0a2923e6b32a31659e8ebe7',
  worker: {
    name: 'docie',
    entrypoint: './backend/src/cloudflareWorker.js',
    compatibilityDate: '2026-12-04',
    compatibilityFlags: ['nodejs_compat'],
    observability: {
      enabled: true,
      traces: {
        enabled: true,
      },
    },
    assets: {
      notFoundHandling: 'single-page-application',
      runWorkerFirst: ['/api/*'],
    },
    env: {
      ASSETS: bindings.assets(),
    },
  },
});
