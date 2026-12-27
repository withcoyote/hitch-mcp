import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { demoReport } from '../src/report-demo.mjs';
import { homepage, reportHtml, reportPolicy, reportText } from '../src/report-view.mjs';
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

function weeklyView(html) {
  const section = html.match(/<section [^>]*aria-label="Weekly review"[^>]*>(.*?)<\/section>/s);
  assert.ok(section,'Missing weekly review');
  return section[1];
}

test('weekly rows disclose their own evidence without sending a sample reader to GitHub', () => {
  const report = demoReport();
  const week = weeklyView(reportHtml(report));
  const rows = [...week.matchAll(/<details><summary>(.*?)<\/summary>(.*?)<\/details>/gs)];
  const proof = name => {
    const row = rows.find(([,summary]) => summary.includes(name));
    assert.ok(row,'Missing review row for ' + name);
    return row[2];
  };
  assert.match(proof('Check a failed thread'),/Thread search.*\$0\.93 billed.*47\.5 s combined tool time/);
  assert.match(proof('Fix example/shop #85'),/Fix the mobile order summary/);
  assert.match(proof('Check a $12.90 increase'),/\$17\.25 billed.*\$4\.35 previous/);
  assert.match(proof('Compare overlapping work'),/example\/shop #83.*example\/shop #85/);
  assert.match(proof('Review example/shop #83'),/Check tax rounding at checkout/);
  assert.match(proof('Inspect download calls'),/1 slow call.*1 timed call/);
  assert.doesNotMatch(week,/href=/);

  report.demo = false;
  const live = weeklyView(reportHtml(report));
  assert.match(live,/href="https:\/\/github.com\/example\/shop\/pull\/85" target="_blank" rel="noopener noreferrer"/);
});

test('weekly pull counts distinguish verification and deployment and skip a truncated list', () => {
  const report = demoReport();
  const week = weeklyView(reportHtml(report));
  assert.match(week,/5 linked/);
  assert.match(week,/1 verified/);
  assert.match(week,/1 deployed/);
  report.delivery.omitted = 1;
  const truncated = reportHtml(report);
  assert.doesNotMatch(weeklyView(truncated),/5 linked|1 verified|1 deployed/);
  assert.match(truncated,/6 linked/);
});

test('a request without sampled timings or charges keeps its identifier without inventing zeroes', () => {
  const report = summarize({ window:demoReport().window, threads:[
    { id:'thread_draft', title:'Choose a release date', projectId:'project_shop', needsYou:true }
  ] });
  const week = weeklyView(reportHtml(report));
  assert.match(week,/Answer a request.*Choose a release date.*Thread thread_draft/s);
  assert.doesNotMatch(week,/\$0\.00|0 ms|0 linked|undefined/);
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

test('the public homepage can only render fictional data and has no active content or credential fields',t => {
  t.mock.method(globalThis,'fetch',()=>assert.fail('unexpected network access'));
  const html = homepage({title:'private example', CAPY_API_KEY:'fake credential'});
  assert.match(html,/Fictional projects/);
  assert.match(html,/What shipped in Capy this week/);
  assert.match(html,/Run your own report/);
  assert.equal((html.match(/type="radio"/g) ?? []).length,5);
  assert.doesNotMatch(html,/private example|fake credential|<script|<form|<iframe|<img|<link|<input(?! type="radio")/i);
  assert.ok([...html.matchAll(/href="([^"]+)"/g)].every(([,url])=>url==='#start' || url.startsWith('https://github.com/withcoyote/hitch-mcp')));
  assert.ok(Buffer.byteLength(html)<32000);
});

test('doctor is offline unless requested and never prints a key or project identifiers',()=>{
  const invoke = (args,setup='',env={}) => spawnSync(process.execPath,['--import','data:text/javascript,'+encodeURIComponent(setup),
    'bin/hitch.mjs','doctor','--json',...args],{encoding:'utf8',env});
  const env = {CAPY_API_KEY:'example_doctor_key'};
  const local = invoke([],'globalThis.fetch=()=>{throw Error()}',env);
  assert.equal(local.status,0);
  assert.equal(JSON.parse(local.stdout).projects.state,'not_checked');
  const live = invoke(['--check'],`globalThis.fetch=async (url,init)=>{
    if (String(url)!=='https://api.capy.ai/api/v1/projects'||init.redirect!=='manual')throw Error();
    return Response.json({items:[{id:'project_hidden'}]});
  }`,env);
  assert.equal(live.status,0);
  assert.equal(JSON.parse(live.stdout).projects.count,1);
  assert.doesNotMatch(local.stdout+live.stdout+live.stderr,/example_doctor_key|project_hidden/);
  const absent = invoke(['--check']);
  assert.equal(absent.status,1);
  assert.equal(JSON.parse(absent.stdout).projects.state,'key_missing');
});

test('a public PR report needs no GitHub CLI and cannot pass local credentials to GitHub',()=>{
  const url='https://github.com/example/shop/pull/42';
  const script=`globalThis.fetch=async (url,init)=>{
    if(String(url)!=='https://api.github.com/repos/example/shop/pulls/42'||init.redirect!=='error'||
      new Headers(init.headers).has('authorization')||init.method!=='GET') throw Error('wrong request');
    return Response.json({number:42,html_url:'https://github.com/example/shop/pull/42',draft:false,merged:false,
      state:'closed',base:{repo:{full_name:'example/shop'}},head:{sha:'a'.repeat(40)}});
  }`;
  const result=execFileSync(process.execPath,['--import','data:text/javascript,'+encodeURIComponent(script),...cli,'--public-pr',url,'--json'],
    {encoding:'utf8',env:{CAPY_API_KEY:'test_only',GH_TOKEN:'test_only'}});
  assert.equal(JSON.parse(result).delivery.items[0].state,'closed');
  assert.doesNotMatch(result,/test_only/);
  for(const options of [['--pr',url],['--cache'],['--all']]) {
    assert.equal(spawnSync(process.execPath,[...cli,'--public-pr',url,...options],{env:{}}).status,1);
  }
});

test('two separate deep CLI runs resume by credential and recheck the tail page',t => {
  const home = mkdtempSync(join(tmpdir(),'hitch-local-review-'));
  t.after(() => rmSync(home,{force:true,recursive:true}));
  const stub = `const at = '${new Date(Date.now()-60000).toISOString()}';
  const thread = { id:'job', projectId:'project_example', status:'idle', needsYou:false, owed:false, createdAt:at, lastActivityAt:at };
  const list = items => Response.json({items,cursor:null});
  globalThis.fetch=async (url,init) => {
    if(url.origin!=='https://api.capy.ai' || (init.method??'GET')!=='GET') throw Error();
    switch(url.pathname) {
      case '/api/v1/projects': return list([{id:thread.projectId}]);
      case '/api/v1/captains': return list([]);
      case '/api/v1/threads': return list([thread]);
      case '/api/v1/threads/job': return Response.json(thread);
      case '/api/v1/usage/series': return Response.json({}, {status:403});
      case '/api/v1/threads/job/messages': {
        const tail = url.searchParams.has('after');
        const durationMs = tail ? Number(process.env.TAIL) : 20;
        return Response.json({items:[{id:tail?'last':'first',source:'tool',createdAt:at,text:'hidden output',
          calls:[{tool:'read',durationMs}]}],cursor:tail?null:'event_0000000001',beforeCursor:null});
      }
      default:throw Error();
    }
  }`;
  const runDeep = (key,duration) => JSON.parse(execFileSync(process.execPath,[
    '--import','data:text/javascript,'+encodeURIComponent(stub),...cli,'--all','--deep','--cache','--json'
  ],{encoding:'utf8',env:{HOME:home,CAPY_API_KEY:key,TAIL:String(duration)}}));
  const first = runDeep('local_fixture',10), next = runDeep('local_fixture',30), other = runDeep('other_fixture',30);
  assert.equal(first.coverage.pagesRead,2);
  assert.equal(first.performance.combinedMs,30);
  assert.equal(next.coverage.pagesRead,1);
  assert.equal(next.coverage.pagesReused,1);
  assert.equal(next.performance.combinedMs,50);
  assert.equal(next.costs.billedUsd,null);
  assert.equal(other.coverage.pagesRead,2);
  assert.doesNotMatch(JSON.stringify(next),/hidden output|local_fixture/);
});
