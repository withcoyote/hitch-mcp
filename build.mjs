import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { ContractError, verify } from './tools/contract/generate.mjs';

// The build checks the pinned contract itself, however it is started. Without it nothing is bundled.
try { verify(); } catch (e) {
  if (!(e instanceof ContractError)) throw e;
  console.error('contract: ' + e.message);
  process.exit(1);
}
const { capyOperation, capyTools, OPERATIONS } = await import(new URL('./src/capytools.mjs', import.meta.url).href);
const usedOperations = new Set(capyTools.map(tool => capyOperation(tool.name)));

// The Worker builds its tools from only some of the contract's operations. Bundling just those rows keeps the
// generated Worker under its size limit; the complete generated contract stays on disk for tests and audits.
const usedContract = {
  name: 'used-contract',
  setup(b) {
    b.onLoad({ filter: /[\\/]contracts[\\/]contract\.json$/ }, args => {
      const contract = JSON.parse(readFileSync(args.path, 'utf8'));
      // Locally defined inputs replace the full upstream body for these operations.
      const operations = contract.operations.filter(op => usedOperations.has(op.operation_id)).map(op => {
        if (OPERATIONS.has(op.operation_id)) return op;
        const { operation_id, name, method, path, category } = op;
        return { operation_id, name, method, path, category };
      });
      if (operations.length !== usedOperations.size) throw new Error('The contract is missing an operation the Worker reads.');
      return { contents: JSON.stringify({ ...contract, operations }), loader: 'json' };
    });
  },
};

await build({
  plugins: [usedContract],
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
