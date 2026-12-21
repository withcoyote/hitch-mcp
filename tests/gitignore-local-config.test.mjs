import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const checkout = { skip: !existsSync(new URL('../.git', import.meta.url)) && 'Git checkout required' };

test('git ignores every local Wrangler configuration and dev-vars file', checkout, () => {
  for (const file of ['wrangler.jsonc', 'wrangler.json', 'wrangler.toml', '.dev.vars', '.dev.vars.staging', '.dev.vars.production']) {
    assert.equal(spawnSync('git', ['check-ignore', '-q', '--no-index', '--', file], { cwd: root }).status, 0, file + ' is not ignored');
  }
  assert.equal(spawnSync('git', ['check-ignore', '-q', '--no-index', '--', 'wrangler.example.jsonc'], { cwd: root }).status, 1);
});
