import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { demoReport } from '../src/report-demo.mjs';
import { reportHtml, reportPolicy, reportText } from '../src/report-view.mjs';
import { reportStyle } from '../src/report-style.mjs';
import { summarize } from '../src/work-report.mjs';
import worker from '../src/worker.mjs';

const cli = ['bin/hitch.mjs','report'];
const run = (...args) => execFileSync(process.execPath, [...cli,...args], {encoding:'utf8',env:{}});
test('demo works without dependencies, credentials or network and matches the compiled entry data', async t => {
  const dir = mkdtempSync(join(tmpdir(),'hitch-offline-'));
  t.after(() => rmSync(dir,{force:true,recursive:true}));
  const file = join(dir,'report.html');
  const data = JSON.parse(run('--demo','--json'));
  assert.equal(data.performance.slow,4);
  assert.equal(data.weekly.delta.billedUsd,17.28);
  assert.equal(data.delivery.items.filter(i => i.state === 'verified').length,1);
  assert.equal(data.overlap.candidates,1);
  assert.equal(data.costs.threads[0].billedUsd,17.25);
  run('--demo','--html',file);
  const html = readFileSync(file,'utf8');
  assert.throws(() => execFileSync(process.execPath,[...cli,'--demo','--html',file],{stdio:'pipe'}), /file exists/);
  assert.equal(readFileSync(file,'utf8'),html);
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o077,0);
  const network = t.mock.method(globalThis,'fetch', () => assert.fail('network access'));
  const req = new Request('https://hitch.example/demo?project=private');
  const result = await worker.fetch(req,{ CAPY_REPORTS_ENABLED:'true', CAPY_API_KEY:'test_secret' });
  assert.equal(result.status,200);
  assert.equal(await result.text(), html);
  assert.equal(network.mock.callCount(),0);
  assert.equal((await worker.fetch(req,{})).status,404);
  assert.equal((await worker.fetch(new Request(req.url,{method:'POST'}),{})).status,405);
  assert.ok(result.headers.get('Content-Security-Policy').startsWith(reportPolicy));
  assert.ok(reportPolicy.includes(createHash('sha256').update(reportStyle).digest('base64')));
  assert.doesNotMatch(html,/<script|href="https?:|test_secret|project=private/);
  const verified = data.delivery.items.find(p => p.state === 'verified');
  const evidence = html.split('<details>').find(row => row.includes(verified.title));
  assert.ok(evidence.includes(verified.merge) && evidence.includes(verified.deployedAt) && evidence.includes(verified.verifiedAt));
  assert.match(run('--demo'),/83\.5%/);
});

test('unknown, ambiguous and credential-bearing command lines stop with a fixed message', () => {
  for (const args of [['--all'], ['--demo','--project','project_hidden'], ['--since','20d','--all'],
    ['--pr','https://example.org/not-a-pr'], ['--project','..'], ['--token','private_example']]) {
    const result = spawnSync(process.execPath,[...cli,...args],{encoding:'utf8',env:{}});
    assert.equal(result.status,1);
    assert.doesNotMatch(result.stderr, /private_example|\.\.\/|example\.org|project_hidden/);
  }
});

test('untrusted thread labels stay plain text in HTML and terminal output', () => {
  const r = demoReport();
  r.costs.threads[0].title = r.weekly.actions[0].title = '<script>alert(1)</script>\x1b[2J';
  assert.doesNotMatch(reportText(r),/\x1b/);
  assert.match(reportHtml(r),/&lt;script&gt;/);
  assert.doesNotMatch(reportHtml(r),/<script>/);
});

test('the project table distinguishes namesakes, empty projects, zero charges and missing measurements', () => {
  const projects = [
    { projectId:'project_shop', name:'Home', active:1 },
    { projectId:'project_guest', name:'Home', active:0 },
    { projectId:'project_other', name:'Other <notes>', active:0 }
  ];
  const current = { coverage:{ complete:true }, groups:[
    { dimensions:{ threadId:'thread_one' }, dollars:{ billedDollars:0 } },
    { dimensions:{ threadId:'private' }, dollars:{ billedDollars:3.75 } }
  ] };
  const report = summarize({ window:demoReport().window, projects, current,
    threads:[{id:'thread_one',projectId:'project_shop'}] });
  const html = reportHtml(report);
  const rows = [...html.matchAll(/<tr><th scope="row">Home · ([^<]+)<\/th>(.+?)<\/tr>/gs)];
  assert.equal(rows.length,2);
  assert.notEqual(rows[0][1],rows[1][1]);
  assert.match(rows[0][2],/\$0\.00/);
  assert.doesNotMatch(rows[1][2],/\$|0 ms/);
  assert.match(html,/Other &lt;notes&gt;/);
  assert.match(html,/\$3\.75 could not be matched to a project/);
});

test('a GitHub-only review does not suggest Capy coverage or billing access', () => {
  const url = 'https://github.com/example/shop/pull/42';
  const html = reportHtml(summarize({ window:demoReport().window, githubOnly:true, threads:[], extraPulls:[url] }));
  assert.match(html,/Only supplied pull requests were checked/);
  assert.match(html,/Unverified/);
  assert.ok(html.includes('href="' + url + '"'));
  assert.doesNotMatch(html,/active threads|Total billed|Timing coverage|What changed/i);
});
