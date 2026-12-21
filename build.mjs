import { build } from 'esbuild';
import { dirname, join } from 'node:path';
import { ContractError, verify } from './tools/contract/generate.mjs';

// The build checks the pinned contract itself, however it is started. Without it nothing is bundled.
try { verify(); } catch (e) {
  if (!(e instanceof ContractError)) throw e;
  console.error('contract: ' + e.message);
  process.exit(1);
}

// Zod registers its English messages itself and nothing here selects another language, so the other locales
// z.locales and z.core.locales re-export are left out of the bundle (about a third of it). Both keep en.
const englishOnly = {
  name: 'zod-english-only',
  setup(b) {
    b.onResolve({ filter: /^\.\.\/locales\/index\.js$/ }, args => /[\\/]node_modules[\\/]zod[\\/]v4[\\/][a-z]+$/.test(args.resolveDir)
      ? { path: join(args.resolveDir, '../locales/en.js'), namespace: 'zod-english-only' } : undefined);
    b.onLoad({ filter: /.*/, namespace: 'zod-english-only' }, args => ({ contents: 'export { default as en } from "./en.js";', resolveDir: dirname(args.path), loader: 'js' }));
  },
};

await build({
  plugins: [englishOnly],
  entryPoints: ['src/worker.mjs'],
  outdir: 'dist',
  bundle: true,
  format: 'esm',
  target: 'es2022',
  platform: 'browser',
  conditions: ['workerd', 'worker', 'browser'],
  minify: true,
  legalComments: 'none',
});
