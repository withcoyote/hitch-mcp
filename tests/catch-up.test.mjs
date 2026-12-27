import test from 'node:test';
import assert from 'node:assert/strict';
import { connection, fakeIdentityCapy, HARBOR, HOME, LAGOON, identityEnvironment } from './identity-fixtures.mjs';

const name='bridge_attention_inbox', day=86400000;
const now=Date.parse('2026-12-18T18:00:00Z');
const at=ms=>new Date(ms).toISOString();
const thread=(id,projectId=HARBOR,overrides={})=>({
  id,projectId,status:'idle',title:'Work '+id,needsYou:false,owed:false,hasUnreads:false,ask:null,
  createdAt:at(now-day),lastActivityAt:at(now-day),archived:false,...overrides
});

async function setup(t,identity='kiwi_crew') {
  let clock=now;
  t.mock.method(Date,'now',()=>clock);
  const env=Object.assign(identityEnvironment(),{CAPY_CATCH_UP_ENABLED:'true',CAPY_WORK_OVERVIEW_ENABLED:'true',CAPY_USAGE_ENABLED:'false'});
  const client=await connection(env,identity), api=fakeIdentityCapy(t);
  const captain=thread('jam_a', HARBOR,{name:'Harbor',crewCount:1,crewNeedsYou:0});
  const crew=thread('jam_b',HARBOR,{captain:{jamId:captain.id}});
  const direct=thread('jam_d',LAGOON);
  const projects=[{id:HARBOR,name:'Harbor'},{id:LAGOON,name:'Lagoon'},{id:HOME,name:identity==='legacy'?'Home':'private project'}];
  const sets=new Map([[HARBOR,[captain,crew]],[LAGOON,[direct]],[HOME,[]]]);
  const data={captain,crew,direct,projects,sets,intercept:()=>null};
  api.intercept(({path,query,method})=>{
    const params=new URLSearchParams(query);
    const custom=data.intercept(path,params);
    if(custom) return custom;
    if(path.endsWith('/projects')) return Response.json({items:projects});
    if(path.endsWith('/captains')) return Response.json({items:[captain],cursor:null});
    if(path.endsWith('/threads')) return Response.json({items:sets.get(params.get('projectId')),cursor:null});
    if(path.endsWith('/models')) return Response.json({items:[],default:{modelId:'test/default',source:'org'}});
    const [id,part]=path.split('/threads/').at(-1).split('/');
    const row=[...sets.values()].flat().find(r=>r.id===id);
    if(!row) return new Response(null,{status:404});
    if(part==='messages') return Response.json({items:[
      {id:'tool',source:'tool',text:'private command',calls:[{tool:'bash',durationMs:row.ms??200}]},
      {id:'answer',source:'assistant',text:'Test report',createdAt:row.lastActivityAt,clientKey:'private key'}],
      cursor:null,beforeCursor:null});
    return Response.json(row);
  });
  const run=async (args={},c=client)=>{
    const out=(await c.tool(name,{includeAllCrews:true,...args})).structuredContent;
    assert.ok(api.calls.every(r=>r.method==='GET'));
    assert.doesNotMatch(JSON.stringify(out),/private|test_kiwi_crew/);
    return out;
  };
  return {env,client,api,data,run,advance:ms=>{clock+=ms}};
}

test('direct Capy changes after days away replace stale requests, even when already read',async t=>{
  const {run,api,data,advance,env}=await setup(t);
  data.crew.owed=true;
  const first=await run();
  assert.equal(first.complete,true);
  assert.equal(first.coverage,'project_threads');
  assert.equal(first.projectsChecked,2);
  assert.equal(first.threadsChecked,3);
  assert.deepEqual(first.items.map(r=>r.id),['jam_b']);
  assert.equal(first.catchUp.window.basis,'first_week');
  assert.equal(first.catchUp.checkpoint,'saved');
  assert.equal(first.catchUp.window.since,at(now-7*day));
  assert.ok(!api.calls.some(r=>r.query.includes(HOME)||r.path.includes('/messages')));
  advance(3*day);
  const secondClient=await connection(env,'kiwi_crew');
  // Keep the same approved connection past the usual access token lifetime.
  env.DB.raw.prepare('UPDATE oauth_tokens SET expires_at=? WHERE expires_at<=?').run(now+4*day,now+3*day);
  Object.assign(data.crew,{owed:false,lastActivityAt:at(now+day),hasUnreads:false});
  Object.assign(data.direct,{needsYou:true,ask:{kind:'environment',text:'private path'},lastActivityAt:at(now-9*day)});
  const second=await run();
  assert.equal(second.catchUp.window.basis,'last_complete_check');
  assert.equal(second.catchUp.window.previousCheck,at(now));
  assert.deepEqual(second.items.map(r=>r.id),['jam_d']);
  assert.equal(second.items[0].kind,'thread');
  assert.equal(second.items[0].ask.text,null);
  assert.equal(second.catchUp.changed,1);
  assert.equal(second.catchUp.review[0].threadId,'jam_b');
  assert.equal(second.catchUp.review[0].taskOutcome,'not_verified');
  assert.equal((await run({},secondClient)).catchUp.window.basis,'first_week');
  const stored=env.DB.raw.prepare('SELECT * FROM hitch_read_positions').all();
  assert.doesNotMatch(JSON.stringify(stored),/jam_|project_|Work |private|grant_/);
});

test('current failures and quiet running work stay separate from idle, waiting and unread work',async t=>{
  const {run,data}=await setup(t);
  data.crew.status='waiting';
  data.crew.hasUnreads=true;
  data.direct.status='working';
  data.captain.status='failed';
  const r=await run();
  assert.deepEqual(r.items.map(x=>x.id),['jam_a']);
  assert.deepEqual(r.catchUp.silent.map(x=>x.threadId),['jam_d']);
  assert.equal(r.catchUp.silent[0].status,'working');
  assert.equal(r.catchUp.quietMinutes,30);
  assert.equal(r.catchUp.review.length,0);
  assert.equal(r.catchUp.waiting,1);
});

test('a repeated cursor, an inaccessible project or a scope mismatch cannot advance the check',async t=>{
  const {run,data,env}=await setup(t);
  data.captain.owed=true;
  for(const page of [()=>Response.json({items:[],cursor:'123:repeat'}),
    ()=>new Response('private',{status:403}),()=>Response.json({items:[thread('private',HOME)],cursor:null})]) {
    data.intercept=(path,params)=>path.endsWith('/threads')&&params.get('projectId')===LAGOON?page():null;
    const r=await run();
    assert.equal(r.complete,false);
    assert.equal(r.items[0].id,'jam_a');
    assert.ok(r.unresolved.length);
    assert.equal(r.catchUp.checkpoint,'not_advanced');
  }
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM hitch_read_positions').get().n,0);
  data.intercept=()=>null;
  assert.equal((await run()).catchUp.window.basis,'first_week');
});

test('manual replay and one project cannot acknowledge the global view or include fleet billing',async t=>{
  const {run,api,env}=await setup(t,'legacy');
  env.CAPY_USAGE_ENABLED='true';
  const r=await run({projectId:HARBOR,since:at(now-2*day)});
  assert.equal(r.catchUp.window.basis,'explicit');
  assert.equal(r.projectsChecked,1);
  assert.equal(r.catchUp.checkpoint,'manual_replay');
  assert.ok(!api.calls.some(x=>x.path.includes('/usage')||x.query.includes(LAGOON)));
  for(const since of [at(now+1),at(now-32*day),'yesterday','2026-11-31T00:00:00Z']) {
    assert.equal((await run({since})).error.code,'invalid_arguments');
  }
  assert.equal((await run({projectId:LAGOON})).catchUp.window.basis,'first_week');
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM hitch_read_positions').get().n,1);
});

test('a supplied project is verified and late revocation hides even a completed report',async t=>{
  const {run,data,client,env,api}=await setup(t);
  assert.equal((await run({projectId:HOME})).error.code,'project_not_permitted');
  assert.equal(api.calls.length,0);
  data.intercept=path=>{
    if(path.endsWith('/threads'))env.DB.raw.prepare('DELETE FROM oauth_tokens WHERE grant_id=?').run(client.grant);
  };
  assert.equal((await run()).error.code,'identity_unavailable');
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM hitch_read_positions').get().n,0);
});

test('bounded evidence reports committed replies and comparable first shell samples without certifying completion',async t=>{
  const {run,data,api}=await setup(t);
  const rows=Array.from({length:6},(_,i)=>thread('sample_'+i,LAGOON,{
    createdAt:at(now-(i+1)*3600000),lastActivityAt:at(now-(i+1)*3600000),ms:i<3?70000:1200}));
  data.sets.set(LAGOON,rows);
  const r=await run({projectId:LAGOON,includeEvidence:true});
  assert.equal(r.complete,true);
  const e=r.catchUp.evidence;
  assert.equal(e.replies[0].threadId,'sample_0');
  assert.equal(e.replies[0].text,'Test report');
  assert.equal(e.replies[0].taskOutcome,'not_verified');
  assert.equal(e.performance.recentMedianMs,70000);
  assert.equal(e.performance.previousMedianMs,1200);
  assert.equal(e.performance.signal,'slower_sample');
  assert.equal(e.performance.projectId,LAGOON);
  assert.equal(e.performance.sampled,6);
  assert.equal(api.calls.filter(r=>r.path.endsWith('/messages')).length,6);
});

test('spending comparison uses only billed dollars and keeps the previous window equal',async t=>{
  const {run,data,env}=await setup(t,'legacy');
  env.CAPY_USAGE_ENABLED='true';
  const windows=[];
  data.intercept=(path,params)=>{
    if(!path.endsWith('/usage'))return;
    const from=params.get('from'),to=params.get('to');
    windows.push([Date.parse(from),Date.parse(to)]);
    return Response.json({from,to,totals:{billedDollars:to===at(now)?4:0,vmDollars:0,llmDollars:500,imageDollars:0,
      standaloneTokenFeeDollars:0,totalDollars:500},tokens:{inputTokens:1,outputTokens:2,cacheReadTokens:0,cacheWriteTokens:0}});
  };
  const r=await run();
  assert.equal(r.catchUp.spending.billedUsd,4);
  assert.equal(r.catchUp.spending.previousBilledUsd,0);
  assert.equal(r.catchUp.spending.signal,'new_billed_usage');
  assert.equal(r.catchUp.spending.coverage,'fleet');
  assert.equal(r.catchUp.spending.recentDataMayChange,true);
  assert.equal(windows.length,2);
  assert.ok(windows.every(([start,end])=>end-start===7*day));
  assert.doesNotMatch(JSON.stringify(r.catchUp.spending),/500/);
});

test('a project after the first eight and a second thread page both contribute to the same view',async t=>{
  const {run,data}=await setup(t,'legacy');
  for(let i=0;i<9;i++){
    const id='project_extra_'+i;
    data.projects.push({id,name:'Extra'});
    data.sets.set(id,[thread('direct_'+i,id,{owed:i===8})]);
  }
  data.intercept=(path,params)=>{
    if(path.endsWith('/threads') && params.get('projectId')===LAGOON){
      if(!params.has('cursor'))return Response.json({items:[data.direct],cursor:'123:cursor'});
      return Response.json({items:[thread('later',LAGOON,{needsYou:true})],cursor:null});
    }
  };
  const r=await run();
  assert.equal(r.complete,true);
  assert.equal(r.projectsChecked,12);
  assert.deepEqual(r.items.map(row=>row.id).sort(),['direct_8','later']);
});

test('a project filter, a manual replay and a failed sample cannot reset the last complete check',async t=>{
  const {run,advance,env,data}=await setup(t);
  const first=await run();
  advance(15*60000);
  await run({projectId:HARBOR});
  const manual=await run({since:at(now-day)});
  assert.equal(manual.catchUp.checkpoint,'manual_replay');
  data.intercept=path=>path.endsWith('/messages')?Response.json({items:[],cursor:'cursor_repeat_001',beforeCursor:null}):null;
  const incomplete=await run({includeEvidence:true,since:at(now-2*day)});
  assert.equal(incomplete.complete,false);
  assert.ok(incomplete.unresolved.some(x=>x.reason==='reply_incomplete'));
  data.intercept=()=>null;
  const global=await run();
  assert.equal(global.catchUp.window.previousCheck,first.catchUp.window.through);
  assert.equal(global.catchUp.window.since,at(now-300000));
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM hitch_read_positions').get().n,2);
});

test('unavailable storage, missing flags and billing failures stay visible without hiding decisions',async t=>{
  const {run,data,env}=await setup(t,'legacy');
  data.captain.owed=true;
  delete data.direct.needsYou;
  env.CAPY_USAGE_ENABLED='true';
  env.DB.raw.exec('DROP TABLE hitch_read_positions');
  const report=await run();
  assert.equal(report.complete,false);
  assert.equal(report.items[0].id,data.captain.id);
  assert.equal(report.catchUp.checkpoint,'not_advanced');
  assert.equal(report.catchUp.spending.billedUsd,null);
  for(const reason of ['missing_flags','checkpoint_unavailable','usage_unavailable']){
    assert.ok(report.unresolved.some(item=>item.reason===reason));
  }
});

test('metadata-only and explicit reads preserve older clients and never estimate from missing shell timings',async t=>{
  const {run,data,client,api}=await setup(t);
  for(const args of [{since:''},{captainId:'jam_a',includeEvidence:true},{limit:10,since:at(now-day)}]){
    assert.equal((await run(args)).error.code,'invalid_arguments');
  }
  assert.equal(api.calls.length,0);
  const quick=(await client.tool(name,{})).structuredContent;
  assert.equal(quick.coverage,'captain_flags');
  assert.equal(quick.catchUp,undefined);
  const out=await run({projectId:LAGOON,includeEvidence:true});
  assert.equal(out.catchUp.evidence.performance.signal,'insufficient_data');
  assert.equal(out.catchUp.evidence.performance.recentMedianMs,undefined);
  data.direct.status='failed';
  const replay=await run({projectId:LAGOON,since:at(now-2*day),includeEvidence:true});
  assert.equal(replay.items[0].id,'jam_d');
  assert.deepEqual(replay.catchUp.evidence.replies,[]);
});

test('a moved project or a different Captain cannot supply evidence',async t=>{
  const {data,run}=await setup(t);
  data.intercept=path=>path.endsWith('/threads/jam_d')?Response.json({...data.direct,projectId:HOME}):null;
  assert.equal((await run({projectId:LAGOON,includeEvidence:true})).error.code,'project_not_permitted');
  data.intercept=()=>null;
  data.direct.captain={jamId:'private'};
  data.direct.owed=true;
  const report=await run();
  assert.equal(report.complete,false);
  assert.ok(report.unresolved.some(r=>r.reason==='unverified_captain'));
});

test('a recap samples newly started work before longstanding conversations and resumes a long transcript',async t=>{
  const {run,data,api}=await setup(t);
  const long=thread('long_job',LAGOON,{createdAt:at(now-60000),lastActivityAt:at(now-10000)});
  data.sets.get(LAGOON).push(long,thread('old_work',LAGOON,{createdAt:at(now-12*day),lastActivityAt:at(now-1000)}));
  data.captain.lastActivityAt=at(now-500);
  data.intercept=(path,p)=>{
    if(!path.endsWith('/threads/long_job/messages'))return;
    const page=Number(p.get('after')?.split('_').at(-1)??0);
    return Response.json({items:[{id:'answer_'+page,source:'assistant',text:'Result '+page,createdAt:at(now-10000)}],
      cursor:page<16?'position_page_'+(page+1):null,beforeCursor:null});
  };
  const first=await run({includeEvidence:true});
  assert.equal(first.catchUp.reviewCount,5);
  assert.equal(first.catchUp.checkpoint,'not_advanced');
  assert.equal(first.catchUp.evidence.replies[0].state,'incomplete');
  assert.equal(first.catchUp.evidence.replies[0].threadId,'long_job');
  assert.equal(first.catchUp.evidence.replies[0].text,undefined);
  assert.ok(!api.calls.some(r=>/\/(jam_a|old_work)\/messages$/.test(r.path)));
  const next=await run({includeEvidence:true});
  assert.equal(next.complete,true);
  assert.equal(next.catchUp.window.basis,'first_week');
  assert.equal(next.catchUp.checkpoint,'saved');
  assert.equal(next.catchUp.evidence.replies[0].messageId,'answer_16');
  assert.equal(api.calls.filter(r=>r.path.endsWith('/long_job/messages')).length,17);
});

test('timing skips missing measurements, counts file reads and keeps the longest concurrent call',async t=>{
  const {run,data,api}=await setup(t);
  const times=[null,15500,75000,2900,null,890,8700,600,500,300];
  const rows=times.map((ms,i)=>thread('job_'+i,LAGOON,{status:'working',createdAt:at(now-(i+1)*60000)}));
  data.sets.set(LAGOON,rows);
  data.intercept=path=>{
    if(!path.endsWith('/messages'))return;
    const index=Number(path.split('/').at(-2).slice(4));
    const calls=[{tool:'web',durationMs:999999},{tool:'read',durationMs:times[index]}];
    if(times[index]!==null)calls.push({tool:'bash',durationMs:200});
    return Response.json({items:[{id:'tool',source:'tool',text:'',calls}],cursor:null,beforeCursor:null});
  };
  const r=await run({projectId:LAGOON,includeEvidence:true});
  const perf=r.catchUp.evidence.performance;
  assert.equal(perf.sampled,6);
  assert.equal(perf.examined,8);
  assert.equal(perf.recentMedianMs,15500);
  assert.equal(perf.previousMedianMs,890);
  assert.equal(perf.signal,'slower_sample');
  assert.equal(api.calls.filter(c=>c.path.endsWith('/messages')).length,8);
});

test('weekly follow-ups share the directory and only check a specifically approved public repository',async t=>{
  const {run,data,env,api}=await setup(t);
  assert.equal((await run({includeReport:true})).error.code,'reports_disabled');
  env.CAPY_REPORTS_ENABLED='true';
  const repo='example/shop', url='https://github.com/'+repo+'/pull/7', sha='a'.repeat(40);
  assert.equal((await run({publicGitHubRepos:[repo]})).error.code,'invalid_arguments');
  assert.equal(api.calls.length,0);
  data.crew.owed=true;
  data.intercept=path=>path.endsWith('/messages') ? Response.json({items:[{
    id:'answer',source:'assistant',createdAt:at(now-day),text:url+' https://github.com/not-permitted/stuff/pull/2'
  }],cursor:null,beforeCursor:null}) : null;
  const original=globalThis.fetch, github=[];
  let down=false;
  t.mock.method(globalThis,'fetch',async (address,init)=>{
    const {hostname,pathname}=new URL(address);
    if(hostname!=='api.github.com') return original(address,init);
    github.push({pathname,auth:init.headers.Authorization,method:init.method});
    if(down)return new Response(null,{status:503});
    if(pathname.endsWith('/pulls/7'))return Response.json({number:7,state:'open',draft:false,merged:false,
      html_url:url,head:{sha},base:{repo:{full_name:repo}},changed_files:0});
    if(pathname.endsWith('/files'))return Response.json([]);
    if(pathname.endsWith('/check-runs'))return Response.json({total_count:1,check_runs:[{head_sha:sha,status:'completed',conclusion:'failure'}]});
    return Response.json({sha,total_count:0,statuses:[]});
  });
  const basic=await run({includeReport:true});
  assert.equal(github.length,0);
  assert.equal(basic.catchUp.followUps.coverage.completed,2);
  api.calls.length=0;
  const opts={includeReport:true,publicGitHubRepos:[repo]};
  const result=await run(opts);
  const signals=result.catchUp.followUps;
  assert.equal(result.items[0].id,'jam_b');
  assert.equal(signals.actions[0].kind,'fix_pull');
  assert.equal(signals.actions[0].url,url);
  assert.equal(result.catchUp.checkpoint,'saved');
  assert.equal(api.calls.filter(c=>c.path.endsWith('/projects')).length,1);
  assert.equal(github.length,5);
  assert.ok(github.every(c=>!c.auth && c.method==='GET' && c.pathname.startsWith('/repos/example/shop/')));
  down=true;
  const missing=await run(opts);
  assert.equal(missing.catchUp.checkpoint,'not_advanced');
  assert.ok(missing.unresolved.some(g=>g.reason==='review_incomplete'));
});
