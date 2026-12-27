// Hash the working bytes of tracked sources only. Local settings and build inputs stay private.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CONTRACT_SHA256, DESCRIPTION_SHA256 } from './contract/generate.mjs';

const name = 'MANIFEST.sha256', GENERATED = 'contracts/contract.json';
const PRIVATE = 'Untrack the API description, generated contract or build output before continuing: ';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

const REPORT_FIELDS = ['window','coverage','weekly','costs','delivery','performance','overlap'];
const SETTINGS = /(?:^|\/)(?:\.env(?:\..*)?|\.dev\.vars(?:\..*)?|\.wrangler\/.*|wrangler\.(?:toml|jsonc?)|[^/]+\.(?:hitch|pem|key|sqlite3?|db))$/i;

// Inspect content too, so a renamed report or contract still stops packaging.
function checkSource(path, bytes) {
  const text = bytes.toString('utf8').trimStart();
  let value;
  if (text.startsWith('{')) {
    try { value = JSON.parse(text); } catch { /* Source can also start with a brace. */ }
  }
  const report = value && value.demo !== true && REPORT_FIELDS.every(key => Object.hasOwn(value,key));
  if (SETTINGS.test(path) || report || (/^<!doctype html>/i.test(text) && text.includes('<span>Private report</span>'))) {
    throw Error('Remove private configuration or state from the index: ' + path);
  }
  const contract = value && (Object.hasOwn(value, 'openapi') || Object.hasOwn(value, 'swagger') || Object.hasOwn(value, 'paths')
    || (Object.hasOwn(value, 'operations') && Object.hasOwn(value, 'schemas')));
  if (/openapi|(^|\/)dist\/|(^|\/)contracts\/contract\.json(?:\.|$)|\.map$/i.test(path) || contract ||
      /^['"]?(?:openapi|swagger)['"]?\s*:\s*['"]?\d/m.test(text) ||
      [DESCRIPTION_SHA256, CONTRACT_SHA256].includes(sha256(bytes))) {
    throw Error(PRIVATE + path);
  }
}

export function trackedSources() {
  const paths = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
  if (!paths.includes(name)) throw Error('Run from the repository root with a tracked manifest.');
  for (const path of paths) {
    if (/[\r\n\\]/.test(path) || !lstatSync(path).isFile()) throw Error('Unsupported file in source tree');
    checkSource(path, readFileSync(path));
  }
  return paths.filter(path => path !== name).sort();
}

// Every file the Worker build reads, other than packages and the pinned generated contract, must be tracked.
export async function untrackedBuildInputs(tracked) {
  const { build } = await import('esbuild');
  const generated = { name: 'generated-contract', setup(b) {
    b.onResolve({ filter: /(^|\/)contracts\/contract\.json$/ }, args => ({ path: args.path, external: true }));
  } };
  const { metafile } = await build({ entryPoints: ['src/worker.mjs'], bundle: true, write: false, metafile: true, format: 'esm',
    platform: 'browser', conditions: ['workerd', 'worker', 'browser'], logLevel: 'silent', plugins: [generated] });
  const known = new Set(tracked);
  return Object.keys(metafile.inputs).filter(path => !path.startsWith('node_modules/') && path !== GENERATED && !known.has(path)).sort();
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const paths = trackedSources();
  if (paths.includes('build.mjs')) {
    const untracked = await untrackedBuildInputs(paths);
    if (untracked.length) throw Error('The build reads untracked files. Stage or remove them and run npm run manifest: ' + untracked.join(', '));
  }
  const manifest = paths.map(path => sha256(readFileSync(path)) + '  ' + path + '\n').join('');
  if (process.argv[2] === '--write') writeFileSync(name, manifest);
  else if (readFileSync(name, 'utf8') !== manifest) {
    throw Error('Source file list or contents changed. Review the diff, stage new files and run npm run manifest.');
  }
  console.log('Source manifest · ' + paths.length + ' files');
}
