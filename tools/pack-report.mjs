// Build a dependency-free CLI for the GitHub release without the Worker or the generated Capy contract.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import pkg from '../package.json' with { type:'json' };
import { trackedSources } from './manifest.mjs';
import { demoReport } from '../src/report-demo.mjs';
import { homepage, reportHtml } from '../src/report-view.mjs';

const tracked = new Set(trackedSources());
const out = resolve('dist');
mkdirSync(out, {recursive:true});
const dir = mkdtempSync(resolve(out,'pack-'));
try {
  const { metafile } = await build({ entryPoints:['bin/hitch.mjs'], bundle:true, platform:'node', format:'esm',
    target:'node22', outfile:resolve(dir,'hitch.mjs'), metafile:true });
  for (const path of Object.keys(metafile.inputs)) {
    if (!tracked.has(path) || (path !== 'package.json' && !/^(bin|src)\/[\w-]+\.mjs$/.test(path))) throw Error('Unexpected CLI input ' + path);
  }
  chmodSync(resolve(dir,'hitch.mjs'),0o755);
  writeFileSync(resolve(dir,'package.json'), JSON.stringify({ name:'hitch-mcp', version:pkg.version, private:true,
    type:'module', engines:pkg.engines, bin:{ 'hitch-mcp':'hitch.mjs' }, files:['hitch.mjs'], license:'MIT' },null,2)+'\n');
  copyFileSync('LICENSE',resolve(dir,'LICENSE'));
  writeFileSync(resolve(out,'hitch-demo.html'),reportHtml(demoReport()));
  mkdirSync(resolve(out,'site'), { recursive:true });
  writeFileSync(resolve(out,'site/index.html'),homepage());
  const [packed] = JSON.parse(execFileSync('npm',['pack','--json','--ignore-scripts'],{cwd:dir,encoding:'utf8'}));
  const filename = 'hitch-mcp-' + pkg.version + '.tgz';
  if (packed.filename !== filename || packed.files.map(entry => entry.path).sort().join() !== 'LICENSE,hitch.mjs,package.json') {
    throw Error('Unexpected package contents');
  }
  copyFileSync(resolve(dir,filename),resolve(out,filename));
  console.log('Packed ' + filename + ' with CLI, license and package metadata only.');
} finally {
  rmSync(dir, { recursive:true, force:true });
}
