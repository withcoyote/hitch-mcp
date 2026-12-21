import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeContract } from '../tools/contract/generate.mjs';

const temporary = t => { const dir = mkdtempSync(join(tmpdir(), 'bridge-tools-')); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };

test('the generated contract is written readable by its owner only', t => {
  const target = join(temporary(t), 'contract.json'), previous = process.umask(0o022);
  try { writeContract('{"generated":true}\n', target); } finally { process.umask(previous); }
  assert.equal(statSync(target).mode & 0o777, 0o600);
});

test('every tool script still runs when started through a symbolic link', t => {
  const cwd = temporary(t);
  const run = (tool, ...args) => {
    const link = join(cwd, tool.replaceAll('/', '-'));
    symlinkSync(fileURLToPath(new URL('../' + tool, import.meta.url)), link);
    return spawnSync(process.execPath, [link, ...args], { cwd, encoding: 'utf8' });
  };
  const manifest = run('tools/manifest.mjs');
  assert.notEqual(manifest.status, 0);
  assert.match(manifest.stderr, /not a git repository/);
  const generate = run('tools/contract/generate.mjs', '--openapi', join(cwd, 'missing.json'));
  assert.equal(generate.status, 1);
  assert.match(generate.stderr, /^contract: Could not read .*Nothing was written/);
  const audit = run('tools/contract-audit/audit.mjs');
  assert.equal(audit.status, 2);
  assert.match(audit.stderr, /^Usage: node audit\.mjs/);
  const evaluation = run('tools/agent-evals/eval.mjs');
  assert.equal(evaluation.status, 1);
  assert.match(evaluation.stderr, /^Invalid eval input: usage:/);
  const demo = run('tools/agent-evals/demo.mjs');
  assert.equal(demo.status, 0, demo.stderr);
  assert.ok(JSON.parse(demo.stdout).report);
});
