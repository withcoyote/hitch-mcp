import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

// A throwaway repository holding the manifest tool, its contract pins and a tiny Worker source tree.
function repository(t, files) {
  const cwd = mkdtempSync(join(tmpdir(), 'bridge-manifest-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const tool of ['tools/manifest.mjs', 'tools/contract/generate.mjs']) {
    mkdirSync(dirname(join(cwd, tool)), { recursive: true });
    copyFileSync(join(root, tool), join(cwd, tool));
  }
  symlinkSync(join(root, 'node_modules'), join(cwd, 'node_modules'));
  const write = (path, text) => { mkdirSync(dirname(join(cwd, path)), { recursive: true }); writeFileSync(join(cwd, path), text); };
  write('.gitignore', 'node_modules\n');
  write('MANIFEST.sha256', '');
  write('build.mjs', '');
  for (const [path, text] of Object.entries(files)) write(path, text);
  const git = (...args) => execFileSync('git', args, { cwd });
  git('init', '-q');
  git('add', '.gitignore', 'MANIFEST.sha256', 'build.mjs', 'tools', 'src/worker.mjs');
  const manifest = (...args) => spawnSync(process.execPath, ['tools/manifest.mjs', ...args], { cwd, encoding: 'utf8' });
  return { cwd, git, write, manifest };
}

test('the manifest refuses an untracked or ignored module that the Worker build would bundle', t => {
  const r = repository(t, { 'src/worker.mjs': "import './extra.mjs';\nimport './local.mjs';\nexport default {};\n",
    'src/extra.mjs': 'globalThis.extra = 1;\n', 'src/local.mjs': 'globalThis.local = 1;\n' });
  r.write('.gitignore', 'node_modules\nsrc/local.mjs\n');
  let result = r.manifest('--write');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /build reads untracked files.*src\/extra\.mjs, src\/local\.mjs/);
  r.git('add', 'src/extra.mjs', '.gitignore');
  assert.match(r.manifest('--write').stderr, /untracked files[^\n]*src\/local\.mjs/);
  r.git('add', '-f', 'src/local.mjs');
  result = r.manifest('--write');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(r.manifest().status, 0);
  r.write('src/unused.mjs', 'export const unused = 1;\n');
  assert.equal(r.manifest().status, 0, 'a file the build does not read is not a build input');
});

test('the manifest allows the generated contract import, present or not, without hashing it', t => {
  const r = repository(t, { 'src/worker.mjs': "import contract from '../contracts/contract.json' with { type: 'json' };\nexport default contract;\n" });
  let result = r.manifest('--write');
  assert.equal(result.status, 0, result.stderr);
  r.write('contracts/contract.json', '{"operations":[],"schemas":{}}');
  result = r.manifest();
  assert.equal(result.status, 0, result.stderr);
});

test('the manifest refuses an API description or generated contract by content under any name', t => {
  for (const [path, text] of [
    ['contracts/reviewed.json', JSON.stringify({ openapi: '3.1.0', info: { title: 'x' }, paths: {} })],
    ['notes/capy.json', '  ' + JSON.stringify({ swagger: '2.0', paths: {} })],
    ['notes/paths.json', JSON.stringify({ paths: { '/x': {} } })],
    ['build-inputs/capy.yaml', '# copy\nopenapi: 3.1.0\npaths: {}\n'],
    ['contracts/old.json', JSON.stringify({ checked: '2026-01-01', operations: [], schemas: {} })],
  ]) {
    const r = repository(t, { 'src/worker.mjs': 'export default {};\n' });
    assert.equal(r.manifest('--write').status, 0);
    r.write(path, text);
    r.git('add', path);
    const result = r.manifest('--write');
    assert.equal(result.status, 1, path);
    assert.match(result.stderr, new RegExp('Untrack the API description.*' + path.replace('.', '\\.')), path);
  }
});

test('ordinary JSON, YAML and Markdown that mention the API description are still accepted', t => {
  const r = repository(t, { 'src/worker.mjs': 'export default {};\n',
    'package.json': JSON.stringify({ name: 'x', scripts: { openapi: 'node x' } }),
    'docs/notes.md': 'The openapi: field is not stored here.\n  openapi: 3.1.0 in an indented example\n',
    'config.yaml': 'name: bridge\nopenapi_source: https://example.invalid\n' });
  r.git('add', 'package.json', 'docs/notes.md', 'config.yaml');
  const result = r.manifest('--write');
  assert.equal(result.status, 0, result.stderr);
});

test('release checks reject private settings and cached state even if staged', t => {
  const r = repository(t, { 'src/worker.mjs':'export default {};\n' });
  for (const [name,content] of [['report.txt','<!doctype html><html><span>Private report</span></html>'],
    ['week.json',JSON.stringify({window:{},coverage:{},weekly:{},costs:{},delivery:{},performance:{},overlap:{}})]]) {
    r.write(name,content);
    r.git('add',name);
    assert.match(r.manifest('--write').stderr,/private configuration or state/);
    r.git('rm','--cached','-q',name);
  }
  for (const name of ['.dev.vars','.env.local','wrangler.jsonc','a/wrangler.toml','.wrangler/state/data','local.hitch','secret.key','data.sqlite']) {
    r.write(name,'example data');
    r.git('add',name);
    const result = r.manifest('--write');
    assert.equal(result.status,1,name);
    assert.match(result.stderr,/private configuration or state/);
    r.git('rm','--cached','-q',name);
  }
});
