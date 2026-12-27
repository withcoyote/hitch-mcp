import assert from 'node:assert/strict';
import test from 'node:test';
import { githubReceipts, publicGitHub } from '../src/report-github.mjs';
import { pullReference, reportWindow, summarize } from '../src/work-report.mjs';

const repo = 'example/basket', url = 'https://github.com/' + repo + '/pull/';
const head = 'a'.repeat(40), merge = 'b'.repeat(40);
const verifyCheck = 'checks/shop in production';
function github(options = {}) {
  const calls = [];
  const read = async path => {
    calls.push(path);
    const number = Number(/pulls\/(\d+)/.exec(path)?.[1]);
    if (path.endsWith('/files?per_page=100')) return [{filename:'lib/shipping.js'}, {filename:number+'.js'}];
    if (number) return { number, html_url:url+number, draft:options.draft ?? false, state:options.merged?'closed':'open',
      merged: !!options.merged, merge_commit_sha:merge, head:{sha:options.change && calls.length > 1 ? merge : head},
      base:{repo:{full_name:repo}}, changed_files:2 };
    if (path.includes('/deployments?')) return [{ id:7, sha:options.deployed ?? merge, environment:'production' }];
    if (path.includes('/deployments/7/statuses')) return [{state:options.production ?? 'success',created_at:'2026-10-01T12:00:00Z'}];
    if (path.includes('/check-runs')) {
      const check_runs = options.noChecks ? [] : [{head_sha:options.merged?merge:head, status:'completed',
        app:{slug:'checks'}, name:'shop in production', conclusion:'success', started_at:options.started ?? '2026-10-01T12:01:00Z',
        completed_at:'2026-10-01T12:02:00Z'}];
      return {check_runs, total_count:check_runs.length};
    }
    if (path.includes('/status?')) return { sha:head,total_count:0,statuses:[] };
    throw Error('unexpected request');
  };
  return { calls, read, repos:[repo], verifyCheck };
}

test('only exact named GitHub repositories can be read, with no query strings or redirects', async t => {
  const gh = github();
  for (const bad of [url+'0', url+'1?key=secret', url+'3/more', 'http://github.com/a/b/pull/1',
    'https://github.com/example/../pull/1','https://github.com.example.org/a/b/pull/1']) assert.equal(pullReference(bad),null);
  await githubReceipts([url+1,'https://github.com/other/basket/pull/2'], { ...gh,repos:[] });
  assert.deepEqual(gh.calls, []);
  const pick = await githubReceipts([url+1,url+2], { ...gh,repos:[],requested:[url+2] });
  assert.deepEqual([...pick.keys()],[url+2]);
  assert.ok(gh.calls.every(path => !path.includes('/pulls/1')));
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (to, init) => { requests.push({to,init}); return new Response(null, {status:403}); });
  const r = await githubReceipts([url+1], { ...gh,read:publicGitHub(Date.now()+5000, async () => {}) });
  assert.equal(r.get(url+1).state, 'unverified');
  assert.equal(requests.length,1);
  assert.equal(requests[0].to,'https://api.github.com/repos/example/basket/pulls/1');
  assert.equal(requests[0].init.redirect,'error');
  assert.equal(requests[0].init.headers.Authorization,undefined);
});

test('one lookup per PR, no green check by default, and match shared filenames only across open PRs', async () => {
  const gh = github();
  const extraPulls = [url+1, url+2];
  const receipts = await githubReceipts([...extraPulls,url+1], gh);
  assert.equal(receipts.get(url+1).checks,'passed');
  assert.equal(gh.calls.filter(p => p.endsWith('/pulls/1')).length,2);
  const report = summarize({ window:reportWindow(7,Date.now()), threads:[], receipts,extraPulls });
  assert.equal(report.overlap.candidates,1);
  assert.ok(report.overlap.items[0].key.includes('lib/shipping.js'));
  assert.doesNotMatch(JSON.stringify(report),/1\.js|2\.js/);
  assert.equal((await githubReceipts([url+1], github({noChecks:true}))).get(url+1).checks,'none');
  assert.equal((await githubReceipts([url+1], github({change:true}))).get(url+1).reason,'pull_changed');
});

test('production evidence ties the latest deployment and a later named check to the actual merge', async () => {
  const check = async opts => (await githubReceipts([url+4],github({merged:true,...opts}))).get(url+4);
  assert.equal((await check({deployed:head})).state,'merged');
  assert.equal((await check({production:'failure'})).state,'merged');
  assert.equal((await check({started:'2026-10-01T11:59:59Z'})).state,'deployed');
  assert.equal((await check({noChecks:true})).state,'deployed');
  assert.equal((await check({})).state,'verified');
});

test('prioritize failed checks and conflicts, then review the base of a verified stack before its child', async () => {
  const extraPulls = [2,1,3,4,5].map(n => url+n);
  const gh = github();
  const sha = n => String(n).repeat(40);
  let fork = false;
  const read = async path => {
    const n = Number(/pulls\/(\d+)$/.exec(path)?.[1]);
    if (n) return { ...await gh.read(path),mergeable:n !== 3,
      head:{sha:sha(n),ref:'branch-'+n,repo:{full_name:fork && n === 1 ? 'other/fork' : repo}},
      base:{sha:sha(n === 2 ? 1 : 0),ref:n === 2 ? 'branch-1' : 'stable',repo:{full_name:repo}} };
    if (path.endsWith('/files?per_page=100')) return [{filename:/pulls\/[12]\//.test(path) ? 'shared.js' : path},{filename:'other-'+path}];
    const hash = /commits\/([0-9]+)/.exec(path)?.[1];
    if (path.includes('check-runs')) return {total_count:1,check_runs:[{head_sha:hash,status:'completed',
      conclusion:hash===sha(4)?'failure':'success'}]};
    return {sha:hash,statuses:[],total_count:0};
  };
  const report = async () => summarize({window:reportWindow(7,Date.now()),threads:[],extraPulls,
    receipts:await githubReceipts(extraPulls,{...gh,read,limit:5})});
  const r = await report();
  assert.deepEqual(r.weekly.actions.map(a => [a.kind,a.url]),[
    ['fix_pull',url+3],['fix_pull',url+4],['review_pull',url+1],['review_pull',url+5],['wait_for_pull',url+2]
  ]);
  assert.equal(r.weekly.actions[0].conflict,true);
  assert.equal(r.weekly.actions[1].checks,'failed');
  assert.equal(r.weekly.actions[2].unblocks,1);
  assert.equal(r.weekly.actions.at(-1).dependsOn,url+1);
  assert.equal(r.overlap.candidates,0);
  assert.doesNotMatch(JSON.stringify(r),/branch-|stable|shared\.js/);
  fork = true;
  const other = await report();
  assert.equal(other.overlap.candidates,1);
  assert.equal(other.delivery.items[0].dependsOn,undefined);
});
