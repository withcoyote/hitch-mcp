import assert from 'node:assert/strict';
import test from 'node:test';
import pkg from '../package.json' with { type:'json' };
import { OPTIONAL_WRITES } from '../src/capytools.mjs';
import { environment } from './d1.mjs';
import { approve, call, fakeCapy, rpc, signIn, tokens } from './helpers.mjs';
import { connection, fakeIdentityCapy, identityEnvironment } from './identity-fixtures.mjs';

test('read-only approval blocks write dispatch even when the install later admits writers', async t => {
  const env = { ...environment(), HITCH_READ_ONLY:'true', CAPY_OPTIONAL_WRITES:OPTIONAL_WRITES.join(','),
    CAPY_WORK_OVERVIEW_ENABLED:'true', CAPY_REPORTS_ENABLED:'true', DOT_ROUTING_ENABLED:'true',
    WORKSPACE_AGENTS_JSON:'{}', CONTINUITY_ENABLED:'true', CONTINUITY_V2_WRITES_ENABLED:'true' };
  const { capy, seen } = fakeCapy(t);
  const s = await tokens(env);
  env.HITCH_READ_ONLY = 'false';
  const response = await call(env,'/token',{ method:'POST',body:new URLSearchParams({
    grant_type:'refresh_token', refresh_token:s.body.refresh_token, client_id:s.clientId }) });
  const access = (await response.json()).access_token;
  const send = (method,params) => rpc(env,access,method,params);
  const listed = (await send('tools/list')).body.result.tools;
  assert.ok(listed.some(t => t.name === 'bridge_work_report'));
  assert.ok(listed.every(t => t.annotations.readOnlyHint));
  assert.equal((await send('server/discover')).body.result.capabilities.events, undefined);
  for (const name of ['capy_thread_create','capy_thread_interrupt','capy_thread_mark_read','capy_message_send',
    'capy_issue_comment','capy_file_upload', ...OPTIONAL_WRITES,'bridge_thread_watch_add','bridge_worker_register',
    'bridge_task_enqueue','bridge_continuity_save','bridge_workspace_agent_run']) {
    assert.equal((await send('tools/call',{ name,arguments:{} })).body.error.code,-32602,name);
  }
  assert.ok((await send('events/subscribe',{})).body.error);
  assert.equal(capy.calls.length + seen.length,0);
  const writer = (await tokens(env)).body.access_token;
  assert.ok((await rpc(env,writer,'tools/list')).body.result.tools.some(t => t.name === 'capy_thread_interrupt'));
  env.HITCH_READ_ONLY = 'typo';
  assert.equal((await rpc(env,writer,'tools/list')).body.result.tools.some(t => !t.annotations.readOnlyHint),false);
});

test('a pending write grant cannot be issued under read-only settings',async () => {
  const env = environment(), s = await signIn(env);
  env.HITCH_READ_ONLY = 'true';
  assert.equal(await approve(env,s.pairing),false);
});

test('doctor compares the effective catalog and version with the actual client without exposing project data', async t => {
  const env = { ...identityEnvironment(), CAPY_REPORTS_ENABLED:'true', CAPY_REPORT_CACHE_ENABLED:'true', HITCH_READ_ONLY:'true' };
  const client = await connection(env,'kiwi_crew'), api = fakeIdentityCapy(t);
  const names = (await client.catalog()).map(t => t.name);
  const run = async args => (await client.tool('bridge_doctor',args)).structuredContent;
  const status = await run({ expectedVersion:'0.0.1',clientTools:[...names.filter(n => n !== 'bridge_work_report'),'private_tool'] });
  assert.deepEqual(status.missingFromClient,['bridge_work_report']);
  assert.equal(status.versionMatch,false);
  assert.equal(status.version,pkg.version);
  assert.equal(status.access,'read_only');
  assert.equal(status.features.progress,true);
  assert.equal(status.scope,'selected_projects');
  assert.deepEqual(status.projects,{state:'readable',count:2,more:false});
  assert.equal(api.calls.length,1);
  assert.doesNotMatch(JSON.stringify(status),/private_tool|project_harbor|project_home|kiwi|Bearer|grant_/);
  assert.equal(env.DB.raw.prepare('SELECT count(*) n FROM hitch_read_positions').get().n,0);
  const refreshed = await run({ clientTools:names.map(name=>'mcp__codex_apps__hitch__'+name) });
  assert.deepEqual(refreshed.missingFromClient,[]);
  env.SUBSCRIPTION_ENCRYPTION_KEY = 'invalid';
  const missingKey = await run({});
  assert.equal(missingKey.features.progress,false);
  assert.match(missingKey.fixes.join(' '),/encryption key/);
  api.intercept(() => Response.json({detail:'private message'}, {status:403}));
  const denied = await run({expectedVersion:pkg.version});
  assert.equal(denied.versionMatch,true);
  assert.equal(denied.projects.state,'permission_denied');
  assert.equal(denied.missingFromClient,null);
  assert.doesNotMatch(JSON.stringify(denied),/private message/);
  env.DB.raw.exec('DROP TABLE hitch_read_positions');
  assert.equal((await run({})).positions,false);
});
