// Exercise the shipped handlers with synthetic GETs, a real restricted grant and SQLite.
// These local observations are not live Capy, callback delivery or a release smoke test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { environment } from './d1.mjs';
import { resolveIdentityEnvironment } from '../src/identities.mjs';
import { workEvidenceTools } from '../src/work-evidence.mjs';

const [runTool, receiptTool] = workEvidenceTools;
const AT = '2026-11-02T19:17:00.000Z', PROJECT = 'project_test', THREAD = 'thread_test', RUN = 'run_test', AUTO = 'automation_test';
const EVENT = '01EVENTreceipt1234', AFTER = '01EVENTearlier1234';
const grant = 'grant_evidence';
async function setup(t) {
  const env = environment(), db = env.DB.raw;
  env.BRIDGE_IDENTITIES_JSON = JSON.stringify({ test: { name: 'Test', target: 'kiwi', enabled: true, project_ids: [PROJECT],
    actor_id: 'user_test', credential_binding: 'CAPY_API_KEY' } });
  db.prepare('INSERT INTO oauth_tokens VALUES (?,?,?,?,?,?)').run('hash','access','client',grant,0,Date.now()+3_600_000);
  db.prepare('INSERT INTO oauth_grant_identities VALUES (?,?,?)').run(grant,'test',0);
  const resolved = await resolveIdentityEnvironment(env, grant);
  const URLS = { automation: '/automations/' + AUTO, thread: '/threads/' + THREAD };
  const json = {
    [URLS.automation]: { id: AUTO, projectId: PROJECT, prompt: 'private prompt', webhookUrl: 'private URL' },
    [URLS.automation+'/runs?limit=20']: { items: [{ id: RUN, automationId: AUTO, status: 'completed', jamId: THREAD, startedAt: AT, completedAt: AT, createdAt: AT, failure: 'private log' }] },
    [URLS.thread]: { id: THREAD, projectId: PROJECT, status: 'idle', lastActivityAt: AT, needsYou: false, ask: 'private question' },
    [URLS.thread+'/messages/'+EVENT+'/versions']: { root: EVENT, versions: [{ id: EVENT, live: false, text: 'private content' }] },
    [URLS.thread+'/messages?after='+AFTER+'&limit=20']: { items: [{ id: EVENT, source: 'user', clientKey: 'synthetic-key', text: 'private content' }], cursor: null },
  };
  const reads = [];
  let intercept;
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    assert.equal(init.method ?? 'GET','GET'); assert.equal(init.body,undefined); assert.equal(init.redirect,'manual');
    const url = new URL(input); assert.equal(url.origin,'https://api.capy.ai'); assert.equal(init.headers.Authorization,'Bearer capy_test');
    assert.ok(url.pathname.startsWith('/api/v1/'));
    const key = url.pathname.slice('/api/v1'.length) + url.search;
    reads.push(key);
    const override = intercept?.(key);
    assert.ok(override instanceof Response || Object.hasOwn(json,key),'unexpected GET ' + key);
    return override ?? Response.json(json[key]);
  });
  t.after(()=>db.close());
  const read = async (tool, args) => {
    const result = await tool.run(resolved,args,grant);
    assert.doesNotMatch(JSON.stringify(result), /private (?:prompt|URL|log|question|content)|synthetic-key/);
    return result.structuredContent;
  };
  return { json, db, urls: URLS, reads, intercept: fn => { intercept = fn; },
    run: (args={ automationId:AUTO, runId:RUN }) => read(runTool,args), receipt: args => read(receiptTool,args) };
}

test('a reported completed run and idle linked thread are not verification of task outcome',async t=>{
  const w = await setup(t), result = await w.run();
  assert.equal(result.run.status,'completed'); assert.equal(result.thread.status,'idle'); assert.equal(result.thread.id,THREAD);
  assert.equal(result.threadEvidence,'same_project_thread_observed'); assert.equal(result.taskOutcome,'not_verified');
  assert.deepEqual(w.reads,[w.urls.automation,w.urls.automation+'/runs?limit=20',w.urls.thread]);
  assert.equal(runTool.annotations.readOnlyHint,true); assert.equal(receiptTool.annotations.readOnlyHint,true);
});

test('withhold absent, unordered or unauthorized run links without reading any thread transcript',async t=>{
  const w = await setup(t), page = w.json[w.urls.automation+'/runs?limit=20'];
  assert.equal((await w.run({automationId:AUTO,runId:'old_run'})).runEvidence,'not_seen_in_recent_runs');
  page.items[0].jamId = null; assert.equal((await w.run()).threadEvidence,'no_link_reported');
  page.items[0].jamId=THREAD; w.json[w.urls.thread].projectId='project_other';
  const hidden = await w.run(); assert.equal(hidden.thread,null); assert.equal(hidden.threadEvidence,'unverified');
  assert.ok(!JSON.stringify(hidden).includes(THREAD));
  page.items.push({...page.items[0]}); assert.equal((await w.run()).error.code,'evidence_unavailable');
  page.items.length=1; page.items[0].automationId='wrong'; assert.equal((await w.run()).error.code,'evidence_unavailable');
  w.json[w.urls.automation].projectId='project_foreign'; w.reads.length=0;
  assert.equal((await w.run()).error.code,'evidence_unavailable'); assert.deepEqual(w.reads,[w.urls.automation]);
});

test('message by original ID reads one versions endpoint, never claims execution or reveals other versions',async t=>{
  const w = await setup(t), args={threadId:THREAD,eventId:EVENT};
  w.json[w.urls.thread+'/messages/'+EVENT+'/versions'].versions.push({id:'01EVENTunrelated123',text:'private content',live:true});
  const result=await w.receipt(args); assert.equal(result.observation,'supplied_event_observed');
  assert.equal(result.eventId,EVENT); assert.equal(result.liveVersion,false); assert.equal(result.workCompleted,'not_observed');
  assert.deepEqual([result.resendAuthorized,result.fenceChanged],[false,false]); assert.ok(!JSON.stringify(result).includes('unrelated'));
  w.intercept(p=>p.endsWith('/versions')?new Response(null,{status:404}):null);
  const missing=await w.receipt(args); assert.equal(missing.observation,'not_seen'); assert.equal(missing.resendAuthorized,false);
});

test('corroborate exact key against the same profile, destination and user event; otherwise disclose no candidate ID',async t=>{
  const w=await setup(t), args={threadId:THREAD,after:AFTER,clientKey:'synthetic-key'};
  const page=w.json[w.urls.thread+'/messages?after='+AFTER+'&limit=20'];
  for (const [identity,destination,expected] of [['other',THREAD,'matching_key_author_unverified'],['test','other_thread','matching_key_author_unverified'],['test',THREAD,'profile_post_and_key_observed']]) {
    w.db.prepare('INSERT OR REPLACE INTO bridge_posts VALUES(?,?,?,?)').run(EVENT,destination,identity,Date.now());
    const result=await w.receipt(args);
    assert.equal(result.observation,expected); assert.equal(result.eventId,expected==='profile_post_and_key_observed'?EVENT:null);
  }
  page.items.push({...page.items[0],id:'01EVENTunrelated123'}); assert.equal((await w.receipt(args)).observation,'ambiguous');
  page.items=[{id:EVENT,source:'assistant',clientKey:args.clientKey}]; page.cursor=AFTER;
  const missing=await w.receipt(args); assert.equal(missing.observation,'not_seen_in_checked_page'); assert.equal(missing.resendAuthorized,false);
  assert.equal(w.reads.filter(k=>k.includes('/messages?')).length,5); // exactly one page for each check; even a repeated cursor does not trigger a retry
});

test('unanchored, malformed, combined or extra-field inputs cause no upstream request',async t=>{
  const w=await setup(t);
  for(const args of [{threadId:THREAD}, {threadId:THREAD,clientKey:'key'}, {threadId:THREAD,eventId:'short'},
    {threadId:THREAD,eventId:EVENT,after:AFTER}, {threadId:THREAD,eventId:EVENT,send:true},
    {threadId:'../wrong',after:AFTER,clientKey:'key'}, {threadId:THREAD,after:AFTER,clientKey:'x\ny'}]) {
    assert.equal((await w.receipt(args)).error.code,'invalid_arguments');
  }
  assert.equal((await w.run({automationId:AUTO,runId:'../x'})).error.code,'invalid_arguments'); assert.deepEqual(w.reads,[]);
});

test('revocation during a lookup suppresses its result and any subsequent read', async t=>{
  const w=await setup(t);
  w.intercept(p=>{if(p===w.urls.automation)w.db.prepare('DELETE FROM oauth_tokens WHERE grant_id=?').run(grant);});
  const result=await w.run(); assert.equal(result.error.code,'identity_unavailable'); assert.deepEqual(w.reads,[w.urls.automation]);
  assert.equal((await w.receipt({threadId:THREAD,eventId:EVENT})).error.code,'identity_unavailable'); assert.equal(w.reads.length,1);
});
