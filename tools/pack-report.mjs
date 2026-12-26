// Build a dependency-free CLI for the GitHub release without the Worker or the generated Capy contract.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import pkg from '../package.json' with { type:'json' };
import { demoReport } from '../src/report-demo.mjs';
import { reportHtml } from '../src/report-view.mjs';

const out = resolve('dist'), dir = resolve(out,'report');
mkdirSync(dir, {recursive:true});
const { metafile } = await build({ entryPoints:['bin/hitch.mjs'], bundle:true, platform:'node', format:'esm',
  target:'node22', outfile:resolve(dir,'hitch.mjs'), metafile:true });
for (const path of Object.keys(metafile.inputs)) {
  if (!/^(bin|src)\/[\w-]+\.mjs$/.test(path)) throw Error('Unexpected CLI input ' + path);
}
chmodSync(resolve(dir,'hitch.mjs'),0o755);
writeFileSync(resolve(dir,'package.json'), JSON.stringify({ name:'hitch-mcp', version:pkg.version, private:true,
  type:'module', engines:pkg.engines, bin:{ 'hitch-mcp':'hitch.mjs' }, files:['hitch.mjs'], license:'MIT' },null,2)+'\n');
copyFileSync('LICENSE',resolve(dir,'LICENSE'));
writeFileSync(resolve(out,'hitch-demo.html'),reportHtml(demoReport()));
execFileSync('npm',['pack','--ignore-scripts','--pack-destination',out],{cwd:dir,stdio:'inherit'});
