import test from 'node:test';
import assert from 'node:assert/strict';
import { identityEnvironment, connection, HARBOR, HOME, LAGOON, fakeIdentityCapy } from './identity-fixtures.mjs';

const model = { id:'test/model',name:'Example',route:'member_seat',reasoningModes:['high'],fast:false,pro:false,ultrafast:false,billing:'private binding' };
const project = {id:HARBOR, repos:[{name:'private repo'}]};
async function setup(t, choose=false) {
  const env=identityEnvironment(false);
  if(choose)env.CAPY_THREAD_CHOICE_ENABLED=JSON.stringify(['kiwi_crew']);
  const c=await connection(env,'kiwi_crew'), server=fakeIdentityCapy(t);
  const records={models:{items:[model]},projects:project};
  server.intercept(({path})=>Response.json(path.endsWith('/models')?records.models:path.endsWith('/automations')?records.automations:records.projects));
  const run=async(name,args)=>{ const answer=(await c.tool(name,args)).structuredContent;
    assert.doesNotMatch(JSON.stringify(answer),/private (binding|repo|prompt|webhook)/);
    assert.ok(server.calls.every(r=>r.method==='GET' && r.auth==='Bearer test_kiwi_crew'));
    return answer; };
  return {env,c,server,records,model:(args={})=>run('bridge_model_readiness',{projectId:HARBOR,modelId:model.id,...args}),
    find:(args={})=>run('bridge_find_automations',{projectId:HARBOR,...args}) };
}
test('model readiness distinguishes the account route, requested mode and bridge selector from runtime eligibility',async t=>{
  const w=await setup(t); let r=await w.model({requiredPayer:'connected_subscription',reasoningMode:'high'});
  assert.deepEqual(r,{projectId:HARBOR,projectReadable:true,modelId:model.id,catalogEvidence:'listed_for_connection',paidBy:'connected_subscription',
    payerMatches:true,reasoningModeSupported:true,newThreadChoiceExposed:false,existingThreadChoiceExposed:false,projectExecutionEligibility:'not_verified',spendingAuthorized:false,workStarted:false});
  w.records.models.items=[{...model,route:'capy'}]; r=await w.model({requiredPayer:'connected_subscription',reasoningMode:'max'});
  assert.deepEqual([r.paidBy,r.payerMatches,r.reasoningModeSupported],['capy_credits',false,false]);
  assert.equal((await w.model({reasoningMode:'future-mode'})).reasoningModeSupported,null);
  w.records.models.items=[]; r=await w.model({requiredPayer:'connected_subscription'});
  assert.deepEqual([r.catalogEvidence,r.paidBy,r.payerMatches],['not_listed_for_connection','unknown',null]);
  w.records.models.items=[model,{...model,route:'capy'}]; assert.equal((await w.model()).catalogEvidence,'ambiguous');
  w.records.models.items=[{...model,route:'future_route'}]; assert.equal((await w.model({requiredPayer:'capy_credits'})).payerMatches,null);
});
test('unreadable project short circuits catalog and opt-in applies only to new threads',async t=>{
  const w=await setup(t,true); const r=await w.model(); assert.equal(r.newThreadChoiceExposed,true); assert.equal(r.existingThreadChoiceExposed,false);
  w.server.calls.length=0; assert.equal((await w.model({projectId:HOME})).error.code,'project_not_permitted'); assert.equal(w.server.calls.length,0);
  w.records.projects={id:LAGOON}; assert.equal((await w.model()).error.code,'unverifiable_project_response'); assert.equal(w.server.calls.length,1);
});
test('find searches one project page, preserves a continuation even on no match, and returns no automation internals',async t=>{
  const w=await setup(t); const row={id:'auto_test',projectId:HARBOR,name:'Nightly',enabled:true,deleted:false,prompt:'private prompt',triggers:['private webhook']};
  w.records.automations={items:[row],cursor:'99:auto_test'};
  const r=await w.find({name:'nightly',enabled:true,limit:2,cursor:'10:previous'});
  assert.deepEqual(r,{projectId:HARBOR,items:[{id:'auto_test',name:'Nightly',enabled:true,deleted:false}],nextCursor:'99:auto_test',searchScope:'one_project_page'});
  assert.equal(w.server.calls.length,1); assert.deepEqual(Object.fromEntries(new URLSearchParams(w.server.calls[0].query)),{projectId:HARBOR,limit:'2',enabled:'true',cursor:'10:previous'});
  const empty=await w.find({name:'not here'}); assert.deepEqual(empty.items,[]);assert.equal(empty.nextCursor,'99:auto_test');
  w.records.automations.items=[{...row,projectId:LAGOON}]; assert.equal((await w.find()).error.code,'unverifiable_answer');
  w.records.automations.items=[row,row]; assert.equal((await w.find({limit:1})).error.code,'unverifiable_answer');
  assert.equal((await w.find()).error.code,'unverifiable_answer'); w.records.automations.items=[];
  assert.equal((await w.find({cursor:w.records.automations.cursor})).error.code,'unverifiable_answer');
  w.server.calls.length=0; for(const args of [{limit:21},{limit:0},{cursor:'unanchored'},{name:' '},{projectId:HOME},{projectIdsNot:true}])assert.ok((await w.find(args)).error);
  assert.equal(w.server.calls.length,0);
});
