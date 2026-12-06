import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { builtinModules } from 'node:module';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import * as esbuild from 'esbuild';
import cfConfig from '../cloudflare.config.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

async function buildCloudflareOutput() {
  const frontendDistDir = path.join(rootDir, 'frontend', 'dist');
  const frontendIndex = path.join(frontendDistDir, 'index.html');
  if (!fsSync.existsSync(frontendIndex)) {
    throw new Error(
      `Build do frontend não encontrado em ${frontendDistDir}. Execute "pnpm build" antes de gerar o bundle Cloudflare.`
    );
  }

  const resolvedConfig =
    typeof cfConfig === 'function' ? await cfConfig({ isPreview: false, mode: 'production' }) : await cfConfig;
  const workerConfig =
    typeof resolvedConfig?.worker === 'function'
      ? await resolvedConfig.worker({ isPreview: false, mode: 'production' })
      : await resolvedConfig?.worker;

  if (!workerConfig?.entrypoint) {
    throw new Error('cloudflare.config.ts precisa definir worker.entrypoint.');
  }

  const outputRoot = path.join(rootDir, '.cloudflare', 'output');
  const v1Root = path.join(outputRoot, 'v1');
  const defaultWorkerDir = path.join(v1Root, 'workers', 'default');
  const bundleDir = path.join(defaultWorkerDir, 'bundle');
  const assetsDir = path.join(defaultWorkerDir, 'assets');

  await fs.rm(outputRoot, { recursive: true, force: true });
  await fs.mkdir(bundleDir, { recursive: true });
  await fs.mkdir(assetsDir, { recursive: true });

  await fs.cp(frontendDistDir, assetsDir, { recursive: true, dereference: true });

  const builtinSet = new Set(
    builtinModules.flatMap((mod) => (mod.startsWith('node:') ? [mod, mod.slice(5)] : [mod, `node:${mod}`]))
  );

  const nodeBuiltinsExternalPlugin = {
    name: 'node-builtins-external',
    setup(build) {
      build.onResolve({ filter: /.*/ }, (args) => {
        if (args.path.startsWith('cloudflare:') || args.path.startsWith('node:')) {
          return { path: args.path, external: true };
        }
        if (builtinSet.has(args.path)) {
          return { path: `node:${args.path}`, external: true };
        }
        return null;
      });
    },
  };

  const outfile = path.join(bundleDir, 'index.js');
  await esbuild.build({
    entryPoints: [path.resolve(rootDir, workerConfig.entrypoint)],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'es2022',
    minify: true,
    mainFields: ['module', 'main'],
    logLevel: 'warning',
    banner: {
      js: "import { createRequire as __cfCreateRequire } from 'node:module'; const require = __cfCreateRequire('file:///worker/index.js');",
    },
    plugins: [nodeBuiltinsExternalPlugin],
  });

  const bundleBytes = await fs.readFile(outfile);
  const gzippedBytes = gzipSync(bundleBytes);
  const rawKiB = (bundleBytes.length / 1024).toFixed(1);
  const gzipKiB = (gzippedBytes.length / 1024).toFixed(1);
  console.log(`Cloudflare Worker bundle: ${rawKiB} KiB raw, ${gzipKiB} KiB gzipped`);

  if (gzippedBytes.length > 3 * 1024 * 1024) {
    throw new Error(`Bundle comprimido (${gzipKiB} KiB) excede o limite de 3 MiB do plano gratuito Cloudflare.`);
  }

  const rootOutputConfig = {
    producer: { name: 'docie-build', version: '1.0.0' },
    ...(resolvedConfig.accountId || resolvedConfig.complianceRegion
      ? {
          settings: {
            ...(resolvedConfig.accountId ? { accountId: resolvedConfig.accountId } : {}),
            ...(resolvedConfig.complianceRegion ? { complianceRegion: resolvedConfig.complianceRegion } : {}),
          },
        }
      : {}),
    buildContext: { isPreview: false },
  };
  await fs.writeFile(path.join(v1Root, 'config.json'), JSON.stringify(rootOutputConfig, null, 2));

  const { entrypoint: _entrypoint, ...workerWithoutEntrypoint } = workerConfig;
  const workerOutputConfig = {
    ...workerWithoutEntrypoint,
    manifest: {
      type: 'complete',
      mainModule: 'index.js',
      modules: {
        'index.js': { type: 'esm' },
      },
    },
  };
  await fs.writeFile(path.join(defaultWorkerDir, 'worker.config.json'), JSON.stringify(workerOutputConfig, null, 2));

  console.log(`Build Output v1 gerado em ${path.relative(rootDir, v1Root)}`);
}

buildCloudflareOutput().catch((err) => {
  console.error(err);
  process.exit(1);
});
