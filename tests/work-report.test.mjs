import test from 'node:test';
import assert from 'node:assert/strict';
import { connection, fakeIdentityCapy, HARBOR, HOME, identityEnvironment } from './identity-fixtures.mjs';
import { reportWindow, summarize, sampleThread } from '../src/work-report.mjs';
import { readReport } from '../src/report-reader.mjs';

const day = 86400000, now = Date.parse('2026-11-18T18:00:00Z');
const iso = days => new Date(now - days * day).toISOString();
const window = reportWindow(7, now);
const thread = (id, overrides) => ({ id, projectId: HARBOR, title: 'Repair checkout loading', needsYou: false, owed: false,
  createdAt: iso(2), lastActivityAt: iso(1), status: 'working', ...overrides });
const call = (tool, durationMs) => ({ tool, durationMs });
const group = (days, ...calls) => ({ id: 'group_' + days, createdAt: iso(days), source: 'tool', text: 'private command', calls });
const usage = groups => ({ coverage: { complete: true }, groups: groups.map(([threadId, billedDollars]) =>
  ({ dimensions: { threadId }, dollars: { billedDollars }, referenceDollars: { connectedSubscription: 300 } })) });

test('measure concurrent groups, missing measurements and adjacent half-open weeks once', () => {
  const item = thread('thread_a');
  const sample = sampleThread(item.id, [
    group(10, call('read', 2000)), group(7, call('bash', 13000), call('read', 8000), call('bash', null)),
    group(1, call('build', 10000)), group(0, call('read', 999999)), group(30, call('read', 999999)),
    { id: 'unplaced', source: 'tool', calls: [call('bash', 5000)] }
  ], window);
  const r = summarize({ window, threads: [item], samples: [sample] });
  assert.equal(r.performance.timed, 3);
  assert.equal(r.performance.untimed, 1);
  assert.equal(r.performance.unknownDate, 1);
  assert.equal(r.performance.combinedMs, 31000);
  assert.equal(r.performance.groupMs, 23000);
  assert.equal(r.performance.slow, 1);
  assert.equal(r.performance.slowMs, 13000);
  assert.equal(r.weekly.previous.groupMs, 2000);
  assert.equal(r.performance.tools[0].tool, 'bash');
  assert.equal(r.performance.projects[0].groupMs, 23000);
  assert.doesNotMatch(JSON.stringify(r), /private command/);
});

test('account for combined private costs and refuse totals from partial or absent weeks', () => {
  const rows = usage([['thread_a', 8.6], ['private', 1.2], ['thread_invisible', 0.2]]);
  const input = { window, threads: [thread('thread_a')], current: rows, previous: usage([['thread_a', 2]]) };
  const r = summarize(input);
  assert.equal(r.costs.billedUsd, 10);
  assert.equal(r.costs.unattributedUsd, 1.4);
  assert.equal(r.costs.threads[0].deltaUsd, 6.6);
  assert.equal(r.weekly.delta.billedUsd, 8);
  assert.doesNotMatch(JSON.stringify(r), /thread_invisible|connectedSubscription/);
  const partial = summarize({ ...input, current: { coverage: { complete: false }, partialGroups: rows.groups } });
  assert.equal(partial.costs.billedUsd, null);
  assert.equal(partial.weekly.delta.billedUsd, null);
  assert.equal(summarize({ window, threads: [] }).costs.billedUsd, null);
});

test('first measured group uses the longest shell or read once per thread, before display limits', () => {
  const threads = [thread('one'),thread('two'),thread('three')];
  const samples = [sampleThread('one',[group(2,call('bash',500),call('read',67000)),group(1,call('bash',82000))],window),
    sampleThread('two',[group(1,call('read',null),call('browser',90000))],window),
    sampleThread('three',[group(1,call('bash',0))],window)];
  const {performance,delivery}=summarize({window,threads,samples});
  assert.equal(performance.firstTimedThreads,2);
  assert.equal(performance.firstOverMinute,1);
  assert.equal(performance.firstMedianMs,33500);
  assert.equal(delivery.unlinked.length,3);
});

test('cost evidence survives the delivery display limit and mixed-case repositories pass MCP validation', async t => {
  const urls = Array.from({length:41},(_,i) => 'https://github.com/example/shop/pull/'+(i+1));
  const samples = [sampleThread('one',[{source:'assistant',text:urls[40],createdAt:iso(1)}],window)];
  const receipts = new Map([[urls[40],{state:'merged'}]]);
  const r = summarize({window, threads:[thread('one')], samples, receipts, extraPulls:urls.slice(0,40), current:usage([['one',3]])});
  assert.equal(r.delivery.omitted,1);
  assert.deepEqual(r.costs.threads[0].evidence,['merged']);
  const {client} = await setup(t);
  const reply = await client.tool('bridge_work_report',{publicGitHubRepos:['Example/Shop']});
  assert.equal(reply.structuredContent.coverage.sampled,1);
});

test('match a task or shared pull request conservatively and never infer shipment from prose', () => {
  const threads = [thread('one'), thread('two', { title: ' Repair  checkout LOADING ' }),
    thread('three', { projectId: HOME }), thread('four', { title: 'Rerun tests' })];
  const rows = [{ id: 'a', source: 'assistant', text: 'Deployed https://github.com/example/shop/pull/17. Private notes', createdAt: iso(2) },
    { id: 'b', source: 'user', text: 'https://github.com/example/shop/pull/987', createdAt: iso(1) }];
  const samples = ['one','four'].map(id => sampleThread(id, rows, window));
  const result = summarize({ window, threads, samples });
  assert.equal(result.delivery.items.length, 1);
  assert.equal(result.delivery.items[0].state, 'unverified');
  assert.equal(result.overlap.items.length, 2);
  assert.ok(result.overlap.items.some(i => i.reason === 'same_title' && i.threadIds.join() === 'one,two'));
  assert.ok(result.overlap.items.some(i => i.reason === 'same_pull'));
  assert.doesNotMatch(JSON.stringify(result), /Private notes|987/);
});

async function setup(t, options = {}, intercept) {
  t.mock.method(Date, 'now', () => now);
  const env = Object.assign(identityEnvironment(), { CAPY_REPORTS_ENABLED: 'true', CAPY_USAGE_ENABLED: 'false' }, options);
  const client = await connection(env, 'kiwi_crew');
  const api = fakeIdentityCapy(t);
  const row = thread('thread_a');
  let end = false;
  api.intercept(({path, query}) => {
    const response = intercept?.(path,new URLSearchParams(query));
    if (response) return response;
    if (path.endsWith('/projects')) return Response.json({ items: [{id:HARBOR,name:'Harbor'}, {id:HOME,name:'hidden project'}] });
    if (path.endsWith('/captains')) return Response.json({items:[], cursor:null});
    if (path.endsWith('/threads')) return Response.json({items:[row], cursor:null});
    if (path.endsWith('/messages')) {
      end = true;
      return Response.json({items:[group(1, call('bash', 17000))], cursor:null, beforeCursor:null});
    }
    if (path.endsWith('/thread_a')) return Response.json(end && row.moved ? { ...row, projectId: HOME } : row);
    return new Response(null, {status:404});
  });
  return { client, api, env, row };
}

test('reports are opt-in MCP reads, enforce the project scope and leave read positions alone', async t => {
  const { client, api, env } = await setup(t);
  const name = 'bridge_work_report';
  assert.equal((await client.catalog()).find(x => x.name === name).annotations.readOnlyHint, true);
  assert.equal((await client.tool(name, { projectId: HOME })).isError, true);
  assert.equal((await client.tool(name, { days: 25 })).isError, true);
  assert.equal(api.calls.length, 0);
  const r = (await client.tool(name, {})).structuredContent;
  assert.equal(r.performance.slowMs, 17000);
  assert.equal(r.costs.billedUsd, null);
  assert.ok(api.calls.every(c => c.method === 'GET' && !c.query.includes(HOME)));
  assert.doesNotMatch(JSON.stringify(r), /private command|hidden project|test_kiwi/);
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) n FROM hitch_read_positions').get().n, 0);
  env.CAPY_REPORTS_ENABLED = 'false';
  assert.equal((await client.catalog()).some(x => x.name === name), false);
});

test('thread that moved while reading does not disclose evidence', async t => {
  const { client, row } = await setup(t);
  row.moved = true;
  const r = await client.tool('bridge_work_report', {});
  assert.ok(r.isError || r.structuredContent.coverage.complete === false);
  assert.doesNotMatch(JSON.stringify(r), /17000|private command/);
});

test('billed dollars for one project include its archived work and never resolve combined private groups', async t => {
  const {client,api} = await setup(t,{CAPY_USAGE_ENABLED:'true'},(path, params) => {
    if (path.endsWith('/usage/series')) {
      const from = params.get('from'), to = params.get('to');
      const items = [['thread_a',2],['old',5],['moved',1],['private',3]].map(([threadId,billedDollars]) => ({
        start:from, end:new Date(Date.parse(from)+day).toISOString(), dimensions:{threadId},
        billedDollars,llmDollars:0,vmDollars:0,imageDollars:0,standaloneTokenFeeDollars:0,
        referenceDollars:{connectedSubscription:9,byok:0},tokens:{inputTokens:0,outputTokens:0,cacheReadTokens:0,cacheWriteTokens:0}
      }));
      return Response.json({from,to,currency:'USD',granularity:'day',groupBy:['thread'],items,cursor:null});
    }
    if(path.endsWith('/old')) return Response.json(thread('old',{archived:true,title:'Archived work'}));
    if(path.endsWith('/moved')) return Response.json(thread('moved',{projectId:HOME,title:'outside project'}));
  });
  const result = (await client.tool('bridge_work_report',{projectId:HARBOR})).structuredContent;
  assert.equal(result.costs.billedUsd,11);
  assert.equal(result.costs.unattributedUsd,4);
  assert.equal(result.costs.threads[0].status,'archived');
  assert.equal(result.costs.threads[0].billedUsd,5);
  assert.doesNotMatch(JSON.stringify(result),/outside project|private|moved/);
  assert.ok(api.calls.every(c => !c.path.endsWith('/private')));
  const reads = api.calls.filter(c => c.path.endsWith('/usage/series'));
  assert.equal(reads.length,2);
  for(const c of reads) assert.deepEqual(new URLSearchParams(c.query).getAll('projectIds'),[HARBOR]);
});

test('replace the capped series with contiguous day ranges, never combine an incomplete pair', async t => {
  t.mock.method(Date,'now',()=>now);
  const requested = [];
  let omit = false;
  const source = { deadline: now+25000,allowed:()=>true,filter:rows=>rows,
    read:async path => path === '/projects' ? {items:[{id:HARBOR}]} : {items:[],cursor:null},
    usage:async range => {
      requested.push(range);
      if(range.from === window.previousFrom) return usage([]);
      if((range.from === window.from && range.to === window.to) || (omit && range.to === window.to))
        return {coverage:{complete:false,reason:'row_limit'},partialGroups:usage([['private',100]]).groups};
      return usage([['private',range.from === window.from ? 4:6]]);
    }
  };
  const r=await readReport({},source);
  assert.equal(r.costs.billedUsd,10);
  assert.equal(requested.length,4);
  assert.equal(requested[2].to,requested[3].from);
  assert.equal(requested[3].to,window.to);
  omit = true;
  const partial=await readReport({},source);
  assert.equal(partial.costs.billedUsd,null);
  assert.equal(partial.weekly.delta.billedUsd,null);
});

test('count a group past the requested page size once and still reject a repeated message', async t => {
  const items = Array.from({ length: 59 }, (_, i) => ({ ...group(1,call('read',100)), id:'message_' + i }));
  items.at(-1).calls.push(call('bash',11000));
  const { client } = await setup(t,{},path => {
    if (path.endsWith('/messages')) return Response.json({items,cursor:null,beforeCursor:null});
  });
  const result = await client.tool('bridge_work_report',{ pages:1 });
  assert.equal(result.structuredContent.performance?.timed,60);
  assert.equal(result.structuredContent.performance.groupMs,16800);
  items.at(-1).id = items[0].id;
  assert.equal((await client.tool('bridge_work_report',{ pages:1 })).structuredContent.error.code,'unverifiable_answer');
});

test('resume at a page boundary without reusing a different thread or publishing a false first group',async t=>{
  const cursor='event_0000000001';
  const {client}=await setup(t,{},(path,params)=>{
    if(path.endsWith('/messages')&&!params.has('after'))
      return Response.json({items:[group(2,call('read',400))],cursor,beforeCursor:null});
  });
  const run=async args=>(await client.tool('bridge_work_report',args)).structuredContent;
  const first=await run({pages:1});
  assert.equal(first.coverage.gaps.find(g=>g.reason==='page_limit').nextCursor,cursor);
  assert.equal(first.performance.timed,1);
  assert.equal((await run({after:cursor})).error.code,'invalid_arguments');
  const next=await run({threadId:'thread_a',after:cursor});
  assert.equal(next.performance.timed,1);
  assert.equal(next.performance.threads[0].firstShellOrReadMs,null);
  assert.ok(next.coverage.gaps.some(g=>g.reason==='continuation_only'));
});

test('cost attribution looks beyond ten current charges and resolves prior-only threads exactly once',async () => {
  const rows=Array.from({length:49},(_,i)=>['past_'+i,1]);
  const visible = new Map([...rows,['older',2]].map(([id])=>[id,thread(id,{archived:true})]));
  const requests=[];
  const source={
    deadline:Date.now()+30000,filter:rows=>rows,allowed:id=>id===HARBOR,
    read:async path=>{
      if(path==='/projects')return {items:[{id:HARBOR}]};
      if(path==='/captains'||path==='/threads')return {items:[],cursor:null};
      const id=path.split('/').at(-1);
      requests.push(id);
      return visible.get(id);
    },
    usage:async r=>usage(r.to===window.to?[...rows,['past_0',2],['private',0.3]]:[['past_0',1],['older',7],['private',0.5]])
  };
  const r=await readReport({to:window.to},source);
  assert.equal(r.costs.billedUsd,51.3);
  assert.equal(r.costs.unattributedUsd,0.3);
  assert.equal(r.costs.previousUnattributedUsd,0.5);
  assert.equal(r.costs.matchedUsd,51);
  assert.equal(r.costs.projects[0].billedUsd,51);
  assert.deepEqual(r.costs.archiveLookup,{candidates:50,attempted:50,matched:50});
  assert.equal(requests.length,50);
  assert.equal(new Set(requests).size,50);
  assert.ok(requests.includes('older') && !requests.includes('private'));
  assert.equal(r.weekly.actions.find(a=>a.kind==='check_increase').threadId,'past_0');
  const capped=await readReport({to:window.to},{...source,archiveLimit:10});
  assert.equal(capped.costs.archiveLookup.attempted,10);
  assert.equal(capped.costs.unattributedUsd,39.3);
  assert.equal(capped.costs.billedUsd,r.costs.billedUsd);
});

test('no spending alert for a small increase, a missing baseline or an increase below twofold',()=>{
  for(const [cur,before] of [[0.25,0],[2,null],[14,12]]) {
    const report=summarize({window,threads:[thread('work')],current:usage([['work',cur]]),
      previous:before==null?undefined:usage([['work',before]])});
    assert.ok(!report.weekly.actions.some(a=>a.kind==='check_increase'));
  }
});

test('a new spend increase below the top 25 totals is still visible',()=>{
  const steady = Array.from({length:25},(_,i)=>['steady_'+i,30]);
  const rows = [...steady,['new',3]];
  const result = summarize({window,threads:rows.map(([id])=>thread(id)),current:usage(rows),previous:usage(steady)});
  assert.equal(result.costs.threads.length,25);
  assert.equal(result.weekly.actions.find(a=>a.kind==='check_increase').threadId,'new');
});
