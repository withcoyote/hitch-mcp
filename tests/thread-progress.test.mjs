import test from 'node:test';
import assert from 'node:assert/strict';
import { call, rpcRequest } from './helpers.mjs';
import { threadProgress } from '../src/thread-progress.mjs';
import { identityEnvironment, connection, HARBOR, HOME } from './identity-fixtures.mjs';

const name = 'bridge_thread_progress', threadId = 'jam_run', after = 'event_0000000001', committed = 'event_0000000002';
const event = (kind, data, id) => (id ? 'id: ' + id + '\r\n' : '') + 'event: ' + kind + '\r\ndata: ' + JSON.stringify(data) + '\r\n\r\n';
const status = event('status',{ threadId, status:'working' });
const done = event('done',{});
const reply = event('transcript',{source:'assistant',id:'row_1',text:'Saved ✓',callId:'not-a-cursor'},committed);
const stream = body => new Response(body,{headers:{'content-type':'text/event-stream; charset=utf-8'}});

async function setup(t) {
  const env = identityEnvironment(), requests = [];
  env.CAPY_WORK_OVERVIEW_ENABLED = 'true';
  const c = await connection(env,'kiwi_crew');
  const state = { projectId:HARBOR, response:()=>stream(status + reply + done), pages:[] };
  t.mock.method(globalThis, 'fetch', async (address,init) => {
    const url = new URL(address);
    assert.equal(init.redirect, 'manual');
    assert.equal(init.method ?? 'GET','GET');
    if (url.pathname.endsWith('/stream')) {
      assert.equal(init.headers.Accept,'text/event-stream');
      requests.push(url);
      return state.response(init.signal);
    }
    if (url.pathname.endsWith('/messages')) {
      state.pages.push(url.searchParams.get('after'));
      return state.transcript?.(url) ?? new Response(null, { status: 503 });
    }
    assert.equal(url.pathname,'/api/v1/threads/' + threadId);
    return Response.json({id:threadId,projectId:state.projectId,status:state.status});
  });
  return {env,c,state,requests,run:async args=>(await c.tool(name, {threadId,after,...args})).structuredContent};
}

test('split UTF-8, CRLF and provisional events yield one committed answer and its stream ID',async t=>{
  const { state,run,requests }=await setup(t);
  const s = status + ': ping\n\nretry: 3000\n\n' + event('new_event',{text:'ignored'}) +
    event('assistant',{callId:'call',text:'provisional'}) + event('tool_call',{name:'private',text:'private'}) +
    event('turn',{phase:'end',outcome:'dropped'}) + reply + reply + event('run',{phase:'end'}) + done;
  state.response=()=>stream(new ReadableStream({start(c){
    for(const byte of new TextEncoder().encode(s)) c.enqueue(Uint8Array.of(byte));
    c.close();
  }}));
  const out=await run();
  assert.equal(out.state,'done');
  assert.equal(out.lastEventId,committed);
  assert.equal(out.latestReply.text,'Saved ✓');
  assert.equal(out.committed,1);
  assert.equal(out.previewDropped,true);
  assert.equal(out.taskOutcome,'not_verified');
  assert.equal(out.toolsStarted,1);
  assert.doesNotMatch(JSON.stringify(out),/private|provisional|callId|ignored/);
  assert.equal(requests.length,1);
  assert.equal(requests[0].searchParams.get('after'),after);
  assert.equal(requests[0].searchParams.get('until'),'run');
});

test('unreadable stream recovers committed records after the receipt, without claiming run completion', async t => {
  const {state,run,requests}=await setup(t);
  state.status='working';
  state.response=()=>stream(status+event('assistant',{text:'draft only'})+'event: transcript\ndata: invalid\n\n');
  state.transcript=() => {
    const first=state.pages.length===1;
    if (!first) state.status='idle';
    return Response.json({ items:[{id:first?'row_a':'row_b',source:'assistant',text:first?'early':'posted'}],
      cursor:first?committed:null,beforeCursor:'older_0000000001' });
  };
  const result=await run();
  assert.deepEqual(state.pages,[after,committed]);
  assert.equal(requests.length,1);
  assert.equal(result.state,'snapshot');
  assert.equal(result.source,'transcript');
  assert.equal(result.streamError,'capy_response_unreadable');
  assert.equal(result.status,'idle');
  assert.equal(result.latestReply.text,'posted');
  assert.equal(result.lastEventId,committed);
  assert.equal(result.committed,2);
  assert.equal(result.taskOutcome,'not_verified');
  assert.doesNotMatch(JSON.stringify(result),/draft only|early/);
});

test('a fallback never reaches behind the receipt or takes an unsettled page for the answer', async t => {
  const {state,run}=await setup(t);
  state.status='working';
  state.response=()=>new Response(null,{status:503});
  state.transcript=()=>Response.json({items:[{id:'tool_row',source:'tool',text:'private'}],cursor:null,beforeCursor:committed});
  const first=await run();
  assert.deepEqual(state.pages,[after]);
  assert.equal(first.state,'snapshot');
  assert.equal(first.latestReply,null);
  assert.equal(first.lastEventId,after);
  state.transcript=()=>Response.json({items:[{id:'a',source:'assistant',text:'not final'}],cursor:after,beforeCursor:null});
  const second=await run();
  assert.equal(second.state,'unsettled');
  assert.equal(second.latestReply,null);
});

test('authorization, cancellation, rate limits and wrong-thread streams do not trigger transcript reads',async t=>{
  const {state,run}=await setup(t);
  state.status='idle';
  for(const refusal of [401,403,429]) {
    state.response=()=>new Response(null,{status:refusal});
    assert.ok((await run()).error);
  }
  state.response=()=>stream(event('status',{threadId:'wrong',status:'working'})+reply);
  assert.ok((await run()).error);
  state.response=()=>stream(status+event('error',{code:'forbidden'}));
  assert.equal((await run()).error.code,'capy_forbidden');
  assert.deepEqual(state.pages,[]);
});

test('a project move during a fallback suppresses all records',async t=>{
  const {state,run}=await setup(t);
  state.status='idle';
  state.response=()=>stream(status+'event: transcript\ndata: invalid\n\n');
  state.transcript=()=>{
    state.projectId=HOME;
    return Response.json({items:[{id:'a',source:'assistant',text:'hidden'}],cursor:null,beforeCursor:null});
  };
  const result=await run();
  assert.equal(result.error.code,'project_not_permitted');
  assert.doesNotMatch(JSON.stringify(result),/hidden/);
});

test('a dropped stream resumes from the last SSE ID and does not replay an uncommitted fragment', async t=>{
  const {state,run,requests}=await setup(t);
  state.response=()=>stream(status + reply + event('assistant',{text:'discard me'}) + 'event: done\ndata: {}');
  const first=await run();
  assert.equal(first.state,'interrupted');
  assert.equal(first.lastEventId,committed);
  assert.doesNotMatch(JSON.stringify(first),/discard/);
  state.response=()=>stream(status + done);
  const second=await run({after:first.lastEventId});
  assert.equal(second.latestReply,null);
  assert.equal(requests[1].searchParams.get('after'),committed);
});

test('no automatic full history replay, missing anchors require explicit opt-in',async t=>{
  const {c,requests}=await setup(t);
  for(const args of [{threadId},{threadId,after,fromStart:true},{threadId,after,waitMs:99999}])
    assert.equal((await c.tool(name,args)).structuredContent.error.code,'invalid_arguments');
  assert.equal(requests.length,0);
  const result=await c.tool(name,{threadId,fromStart:true});
  assert.equal(result.structuredContent.state,'done');
  assert.equal(requests[0].searchParams.has('after'),false);
});

test('a silent stream times out, closes its reader and returns no speculative answer',async t=>{
  const {state,run}=await setup(t);
  let cancelled=false;
  state.response=()=>stream(new ReadableStream({start(c){c.enqueue(Buffer.from(status+event('assistant',{text:'unfinished'})));},
    cancel(){cancelled=true;}}));
  const out=await run({waitMs:250});
  assert.equal(out.state,'timeout');
  assert.equal(out.latestReply,null);
  assert.equal(out.lastEventId,after);
  assert.equal(cancelled,true);
});

test('mismatched status, permission errors, missing event IDs and malformed frames never disclose text',async t=>{
  const {state,run}=await setup(t);
  for(const body of [event('status',{threadId:'other',status:'working'})+reply, status+reply+event('error',{code:'forbidden',message:'private'}),
      status+event('transcript',{id:committed,source:'assistant',text:'private'}),status+'event: status\ndata: nope\n\n',
      status+event('assistant',{text:'x'.repeat(300_000)})]) {
    state.response=()=>stream(body);
    const out=await run();
    assert.ok(out.error);
    assert.doesNotMatch(JSON.stringify(out),/Saved|private/);
  }
  state.response=()=>new Response('private',{status:403});
  assert.equal((await run()).error.code,'capy_forbidden');
  state.response=()=>Response.json({});
  assert.equal((await run()).error.code,'capy_response_unreadable');
});

test('a project move while waiting suppresses even a completed response',async t=>{
  const {state,run}=await setup(t);
  state.response=()=>{ state.projectId=HOME; return stream(status + reply + done); };
  const result=await run();
  assert.equal(result.error.code,'project_not_permitted');
  assert.doesNotMatch(JSON.stringify(result),/Saved/);
});

test('client cancellation closes a live response and a revoked grant withholds recorded rows', async t => {
  const { state, env, c, run } = await setup(t);
  const controller = new AbortController();
  let cancelled = false;
  state.response = () => stream(new ReadableStream({
    start(output) { output.enqueue(Buffer.from(status)); },
    cancel() { cancelled = true; },
  }));
  const result = await threadProgress.run(c.resolved, { threadId, after }, c.grant,
    { signal: controller.signal, progress: () => controller.abort() });
  assert.equal(result.structuredContent.state, 'cancelled');
  assert.equal(cancelled, true);
  state.response = async () => {
    await env.DB.prepare('DELETE FROM oauth_tokens WHERE grant_id=?').bind(c.grant).run();
    return stream(status + reply + done);
  };
  const revoked = await run();
  assert.equal(revoked.error.code, 'identity_unavailable');
  assert.doesNotMatch(JSON.stringify(revoked), /Saved/);
});

test('a rate limit preserves the retry delay and opens no replacement stream', async t => {
  const { state, run, requests } = await setup(t);
  state.response = () => new Response('private', { status: 429, headers: { 'Retry-After': '21' } });
  assert.deepEqual((await run()).error, { code: 'capy_rate_limited', retryAfterSeconds: 21 });
  assert.equal(requests.length, 1);
});

test('a long stream stops at the event limit even with duplicate frames', async t => {
  const { state, run } = await setup(t);
  state.response = () => stream(status + reply.repeat(260) + done);
  const out = await run();
  assert.equal(out.state, 'event_limit');
  assert.equal(out.committed, 1);
  assert.equal(out.lastEventId, committed);
});

test('MCP reports progress before the upstream run ends and never sends reply text as progress', async t => {
  const { state, env, c } = await setup(t);
  let pending;
  state.response = () => stream(new ReadableStream({ start(controller) {
    pending = controller;
    controller.enqueue(Buffer.from(status));
  } }));
  const response = await call(env, '/mcp', rpcRequest(c.access, 'tools/call',
    { name, arguments: { threadId, after, waitMs: 2000 } }, { progressToken: 'read-a' }));
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let wire = '';
  while (!wire.includes('notifications/progress')) {
    const part = await reader.read();
    assert.equal(part.done, false);
    wire += part.value;
  }
  assert.match(wire, /read-a/);
  assert.doesNotMatch(wire, /"result"|Saved/);
  pending.enqueue(Buffer.from(reply + done));
  pending.close();
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    wire += part.value;
  }
  assert.match(wire, /Saved/);
  assert.match(wire, /"state":"done"/);
});

test('a client progress token receives bounded notifications on the original MCP response',async t=>{
  const {env,c}=await setup(t);
  const response = await call(env,'/mcp',rpcRequest(c.access,'tools/call',{name,arguments:{threadId,after}},{progressToken:0}));
  assert.match(response.headers.get('Content-Type'), /^text\/event-stream/);
  const messages=(await response.text()).split('\n').filter(line=>line.startsWith('data:')).map(line=>JSON.parse(line.slice(5)));
  const notices=messages.filter(m=>m.method==='notifications/progress');
  assert.ok(notices.length>=1 && notices.length<=8);
  assert.ok(notices.every((m,i)=>m.params.progressToken===0 && m.params.progress===i+1));
  assert.doesNotMatch(JSON.stringify(notices),/Saved|row_1/);
  assert.equal(messages.at(-1).result.structuredContent.state,'done');
});

test('disconnect without records uses the transcript and pauses on partial progress',async t=>{
  const {state,run}=await setup(t);
  state.status='working';
  state.response=()=>stream(status+event('assistant',{text:'private draft'}));
  state.transcript=()=>Response.json({items:[{id:'pending',source:'assistant',text:'prior page'}],
    cursor:'cursor_000000000'+state.pages.length,beforeCursor:null});
  const r=await run();
  assert.equal(r.state,'incomplete');
  assert.equal(r.streamError,'stream_interrupted');
  assert.equal(r.pagesRead,4);
  assert.equal(r.lastEventId,'cursor_0000000004');
  assert.equal(r.latestReply,null);
  assert.doesNotMatch(JSON.stringify(r),/private draft|prior page/);
});
