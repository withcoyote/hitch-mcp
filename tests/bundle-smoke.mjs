// Run explicitly after the build. Exercise both exported handlers without importing src/.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import pkg from '../package.json' with { type: 'json' };
import { environment } from './d1.mjs';
import { ORIGIN, connect, executionContext, legacyRequest, mockOwner, readRpc, rpcRequest } from './worker-client.mjs';

test('compiled Worker handles OAuth, ChatGPT JSON, Claude SSE and an idle scheduled tick, with Zod in English only', async t => {
  const env = { ...environment(), OAUTH_CLIENTS: 'chatgpt,claude', CALLBACK_HOSTS: '' };
  t.after(() => env.DB.raw.close());
  const owner = await mockOwner(t, env);
  const { default: worker } = await import('../dist/worker.js');
  const { ctx, pending } = executionContext();
  const request = (path, init) => worker.fetch(new Request(ORIGIN + path, init), env, ctx);
  const health = await request('/health');
  assert.equal(health.status, 200);
  assert.equal((await request('/demo')).status, 404);
  assert.deepEqual(await health.json(), { service: 'capy-wake-bridge', status: 'ok', problems: [] });
  const denied = await request('/mcp', rpcRequest(null, 'tools/list'));
  assert.equal(denied.status, 401);
  assert.match(denied.headers.get('WWW-Authenticate'), /^Bearer /);
  assert.equal((await request('/approve')).status, 403);

  const chat = (await connect(request, env, owner)).body.access_token;
  const claude = (await connect(request, env, owner, 'https://claude.ai/api/mcp/auth_callback')).body.access_token;
  async function rpc(access, method, params) {
    const legacy = access === claude;
    const init = (legacy ? legacyRequest : rpcRequest)(access, method, params);
    const response = await request('/mcp', init);
    assert.equal(response.status, 200, method);
    assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
    assert.match(response.headers.get('Content-Type'), legacy ? /^text\/event-stream/ : /^application\/json/);
    const body = await readRpc(response);
    assert.equal(body.id, 1);
    assert.equal(body.error, undefined);
    return body.result;
  }

  const server = { name: 'capy-wake-bridge', version: pkg.version, icons: [['/apple-touch-icon.png', '180x180'], ['/icon-192.png', '192x192'], ['/icon.png', '512x512']]
    .map(([path, size]) => ({ src: ORIGIN + path, mimeType: 'image/png', sizes: [size] })) };
  const icon = await request('/icon.png');
  assert.equal(icon.status, 200);
  assert.equal(icon.headers.get('Content-Type'), 'image/png');
  const discovery = await rpc(chat, 'server/discover');
  assert.deepEqual(discovery._meta['io.modelcontextprotocol/serverInfo'], server);
  assert.ok(discovery.capabilities.events);
  const session = await rpc(claude, 'initialize', {
    protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'fixture', version: '1' } });
  assert.deepEqual(session.serverInfo, server);
  assert.ok(!session.capabilities.events);
  const names = async access => (await rpc(access, 'tools/list')).tools.map(tool => tool.name);
  const tools = await names(chat);
  assert.ok(tools.includes('capy_projects_list') && tools.includes('bridge_thread_watch_add'));
  assert.deepEqual(await names(claude), tools.filter(name => !['bridge_thread_watch_add', 'bridge_thread_watch_remove'].includes(name)));

  assert.equal(pending.length, 0);
  await worker.scheduled({}, env, ctx);
  assert.equal(pending.length, 1);
  await Promise.all(pending);
  for (const access of [chat, claude]) {
    const { structuredContent: status } = await rpc(access, 'tools/call', { name: 'bridge_status', arguments: {} });
    assert.equal(status.target, env.TARGET);
    assert.equal(status.active_subscriptions, 0);
    assert.equal(status.reports, undefined);
    assert.ok(Number.isFinite(Date.parse(status.last_tick)));
  }
  await t.test('both compiled MCP transports serve the opt-in read tools without adding a write', async t => {
    const added = ['bridge_attention_inbox', 'bridge_recent_messages', 'bridge_thread_progress', 'bridge_work_preflight',
      'capy_docks_list', 'bridge_workload_estimate', 'bridge_work_report'];
    assert.ok(added.every(tool => !tools.includes(tool)));
    Object.assign(env, { CAPY_WORK_OVERVIEW_ENABLED: 'true', CAPY_DOCK_READS_ENABLED: 'true', RESOURCE_PLANNING_ENABLED: 'true',
      CAPY_CATCH_UP_ENABLED: 'true', CAPY_REPORTS_ENABLED: 'true' });
    const demo = await request('/demo');
    assert.equal(demo.status, 200);
    assert.match(await demo.text(), /Sample data/);
    const projectId = 'project_example', threadId = 'jam_test', after = 'page_00000000001';
    const message = { id: 'reply', source: 'assistant', text: 'Recorded', createdAt: new Date().toISOString() };
    const captain = { id: 'cap1', projectId, status: 'idle', needsYou: false, owed: true,
      crewNeedsYou: 0, crewCount: 0, lastActivityAt: message.createdAt };
    const thread = { id: threadId, projectId, status: 'idle', needsYou: false, owed: false, lastActivityAt: message.createdAt };
    const paths = [];
    t.mock.method(globalThis, 'fetch', async (address, init) => {
      const url = new URL(address);
      assert.equal(url.origin, 'https://api.capy.ai');
      assert.equal(init.method ?? 'GET', 'GET');
      assert.equal(init.redirect, 'manual');
      paths.push(url.pathname);
      switch (url.pathname.slice('/api/v1'.length)) {
        case '/captains': return Response.json({ items: [captain], cursor: null });
        case '/projects': return Response.json({ items: [{id:projectId, name:'Example'}] });
        case '/threads': return Response.json({ items: [captain,thread], cursor: null });
        case '/threads/jam_test': return Response.json(thread);
        case '/threads/jam_test/messages': return Response.json(url.searchParams.get('after') === after
          ? { items: [message], cursor: null, beforeCursor: after } : { items: [], cursor: after, beforeCursor: null });
        case '/threads/jam_test/stream': return url.searchParams.get('after') === 'old_00000000001'
          ? new Response('event: status\ndata: invalid\n\n',{headers:{'content-type':'text/event-stream'}})
          : new Response(
          'event: status\ndata: {"threadId":"jam_test","status":"idle"}\n\n' +
          'id: page_00000000002\nevent: transcript\ndata: ' + JSON.stringify(message) + '\n\nevent: done\ndata: {}\n\n',
          { headers: { 'content-type': 'text/event-stream' } });
        case '/projects/project_example': return Response.json({ id: projectId });
        case '/models': return Response.json({ items: [{ id: 'model_a', name: 'Example', route: 'member_seat',
          reasoningModes: [], fast: false, pro: false, ultrafast: false, flex: false }] });
        case '/docks': return Response.json({ docks: [] });
        default: assert.fail('unexpected request');
      }
    });
    for (const access of [chat, claude]) {
      const { tools: list } = await rpc(access, 'tools/list');
      for (const name of added) assert.equal(list.find(t => t.name === name)?.annotations.readOnlyHint, true, name);
      assert.equal(list.find(t => t.name === 'capy_thread_create').inputSchema.properties.dock, undefined);
      const call = async (name, args = {}) => (await rpc(access, 'tools/call', { name, arguments: args })).structuredContent;
      assert.deepEqual((await call('bridge_status')).reports, { tool:'bridge_work_report', version:pkg.version });
      assert.equal((await call('bridge_attention_inbox')).items[0].id, 'cap1');
      const first = await call('bridge_recent_messages', { threadId, projectId });
      assert.equal(first.pagesRead, 2);
      const again = await call('bridge_recent_messages', { threadId, projectId });
      assert.equal(again.pagesRead, 1);
      assert.equal(again.positionStorage, 'd1');
      assert.deepEqual(again.items, first.items);
      const progress = await call('bridge_thread_progress', { threadId, after: again.lastPageAfter });
      assert.equal(progress.state, 'done');
      assert.equal(progress.latestReply.text, 'Recorded');
      const preflight = await call('bridge_work_preflight', { projectId, modelId: 'model_a',
        workload: { machine_size: 'bigguy', machine_count: 1, awake_minutes_per_machine: 60 } });
      assert.equal(preflight.cloud.machineMinutes, 1984);
      assert.equal(preflight.paidBy, 'connected_subscription');
      assert.match(preflight.defaultBilling.warning,/unconfirmed/);
      assert.equal(preflight.spendingAuthorized, false);
      assert.deepEqual(await call('capy_docks_list'), { docks: [] });
      const snapshot = await call('bridge_thread_progress', { threadId, after:'old_00000000001' });
      assert.equal(snapshot.state,'snapshot');
      assert.equal(snapshot.latestReply.id,'reply');
      assert.equal(snapshot.taskOutcome,'not_verified');
      const check = () => call('bridge_attention_inbox', {includeAllCrews:true,includeEvidence:true});
      const report = await check();
      assert.equal(report.complete,true);
      assert.equal(report.catchUp.window.basis,'first_week');
      assert.equal(report.catchUp.checkpoint,'saved');
      assert.equal(report.catchUp.evidence.replies[0].messageId,'reply');
      assert.equal(report.items[0].id,'cap1');
      const counts = paths.length;
      const review = await call('bridge_work_report', { projectId, threadId });
      assert.equal(review.coverage.sampled, 1);
      assert.equal(review.weekly.actions[0].kind, 'answer_request');
      assert.equal(paths.slice(counts).filter(path => path.endsWith('/messages')).length,2);
      captain.owed=false;
      captain.status='waiting';
      const updated=await check();
      assert.equal(updated.catchUp.window.basis,'last_complete_check');
      assert.deepEqual(updated.items,[]);
      captain.owed=true;
      captain.status='idle';
    }
    assert.equal(paths.filter(path => path.endsWith('/messages')).length, 18);
    assert.equal(paths.filter(path => path.endsWith('/stream')).length, 4);
  });

  // build.mjs leaves Zod's other languages out. If a Zod or SDK update brings them back by another import, or that
  // stops working, the bundle grows by about a quarter and an Indonesian message is in it again.
  const malformed = await readRpc(await request('/mcp', rpcRequest(chat, 'tools/call', { name: 5 })));
  assert.equal(malformed.error.code, -32602);
  assert.match(malformed.error.message, /Invalid input: expected string, received number/, 'Zod still answers in English');
  env.OAUTH_CLIENTS = 'claude';
  assert.equal((await request('/mcp', rpcRequest(chat, 'tools/list'))).status, 401);
  const bytes = readFileSync(new URL('../dist/worker.js', import.meta.url));
  assert.equal(bytes.includes('Input tidak valid'), false, 'a non-English Zod locale is bundled');
  assert.ok(bytes.length < 900_000, 'dist/worker.js is ' + bytes.length + ' bytes');
  t.diagnostic('dist/worker.js · ' + bytes.length + ' bytes · SHA-256 ' + createHash('sha256').update(bytes).digest('hex'));
});

test('compiled Worker keeps new read-only connections isolated and resumes reports on both approved clients', async t => {
  const env = {...environment(),ACCESS_TEAM_DOMAIN:'https://reports.cloudflareaccess.com',OAUTH_CLIENTS:'chatgpt,claude',HITCH_READ_ONLY:'true',
    CAPY_REPORTS_ENABLED:'true',CAPY_REPORT_CACHE_ENABLED:'true' };
  t.after(() => env.DB.raw.close());
  const owner=await mockOwner(t,env);
  const {default:worker}=await import('../dist/worker.js');
  const request=(path,init)=>worker.fetch(new Request(ORIGIN+path,init),env);
  const chat=await connect(request,env,owner);
  const claude=await connect(request,env,owner,'https://claude.ai/api/mcp/auth_callback');
  env.HITCH_READ_ONLY='false';
  const row={id:'work',projectId:'project_example',createdAt:new Date(Date.now()-10000).toISOString(),
    lastActivityAt:new Date(Date.now()-1000).toISOString(),status:'idle',needsYou:false,owed:false};
  const after='event_0000000001', pages=[];
  t.mock.method(globalThis,'fetch',async (address,init)=>{
    const url=new URL(address);
    assert.equal(url.origin,'https://api.capy.ai');
    assert.equal(init.method??'GET','GET');
    switch (url.pathname.slice(7)) {
      case '/projects':return Response.json({items:[{id:row.projectId}],cursor:null});
      case '/captains':return Response.json({items:[],cursor:null});
      case '/threads':return Response.json({items:[row],cursor:null});
      case '/threads/work':return Response.json(row);
      case '/threads/work/messages':{
        const tail=url.searchParams.has('after');
        pages.push(tail);
        return Response.json({items:[{source:'tool',id:tail?'last':'first',createdAt:row.lastActivityAt,
          text:'private result',calls:[{tool:'read',durationMs:tail?50:20}]}],cursor:tail?null:after,beforeCursor:null});
      }
      default:throw Error('unexpected request');
    }
  });
  for (const [grant,make] of [[chat,rpcRequest],[claude,legacyRequest]]) {
    const rpc=async (method,params)=>readRpc(await request('/mcp',make(grant.body.access_token,method,params)));
    const tools=(await rpc('tools/list')).result.tools;
    assert.ok(tools.every(t=>t.annotations.readOnlyHint));
    assert.equal((await rpc('tools/call',{name:'capy_thread_create',arguments:{}})).error.code,-32602);
    const call=async (name,args)=>(await rpc('tools/call',{name,arguments:args})).result.structuredContent;
    const doctor=await call('bridge_doctor',{expectedVersion:pkg.version,clientTools:tools.map(t=>t.name)});
    assert.equal(doctor.access,'read_only');
    assert.equal(doctor.projects.state,'readable');
    assert.deepEqual(doctor.missingFromClient,[]);
    const first=await call('bridge_work_report',{resume:true});
    const second=await call('bridge_work_report',{resume:true});
    assert.equal(first.coverage.pagesRead,2);
    assert.equal(second.coverage.pagesRead,1);
    assert.equal(second.performance.combinedMs,70);
    assert.deepEqual(first.weekly,second.weekly);
    assert.doesNotMatch(JSON.stringify(second),/private result/);
  }
  assert.deepEqual(pages,[false,true,true,false,true,true]);
});
