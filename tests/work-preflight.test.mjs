import test from 'node:test';
import assert from 'node:assert/strict';
import { connection, fakeIdentityCapy, HARBOR, HOME, identityEnvironment } from './identity-fixtures.mjs';

const model = { id: 'vendor/test', name: 'Test', route: 'capy', billing: 'private account', reasoningModes: ['high'],
  fast: true, pro: false, ultrafast: false, flex: true };
const workload = { machine_size: 'hyper', machine_count: 2, awake_minutes_per_machine: 28 };
const dock = { id: 'dock_a', poolId: 'pool_a', name: 'Studio', state: 'verified', verified: true, paused: false, default: false,
  available: true, online: true, sources: ['api', 'crew'], projectIds: ['private project'] };
const pool = { id: 'pool_a', name: 'West', default: false, dockIds: ['dock_a'], onlineCount: 1 };
const reset = '2099-12-01T00:00:00.000Z';
const name = 'bridge_work_preflight';

async function setup(t, identity = 'legacy') {
  const env = Object.assign(identityEnvironment(false), { CAPY_WORK_OVERVIEW_ENABLED: 'true', RESOURCE_PLANNING_ENABLED: 'true',
    CAPY_DOCK_READS_ENABLED: 'true' });
  const client = await connection(env, identity), api = fakeIdentityCapy(t);
  const data = { models: { items: [model] }, docks: { docks: [{ ...dock }], pools: [{ ...pool }] },
    balance: { currency: 'USD', grantedDollars: 20, usedDollars: 0, remainingDollars: 20, unlimited: false,
      periodStart: null, periodEnd: reset, resetsAt: reset, included: [
        { feature: 'machine_minutes', unit: 'minutes', granted: 500, used: 20, remaining: 480, resetsAt: reset },
      ] },
    [HARBOR]: { id: HARBOR, repos: ['private repo'] } };
  api.intercept(({ path }) => {
    const row = data[path.split('/').at(-1)];
    return row instanceof Response ? row : Response.json(row ?? {}, { status: row ? 200 : 404 });
  });
  async function run(args = {}) {
    const result = (await client.tool(name, { projectId: HARBOR, modelId: model.id, ...args })).structuredContent;
    assert.doesNotMatch(JSON.stringify(result), /private|remainingDollars|grantedDollars|usedDollars/);
    assert.ok(api.calls.every(r => r.method === 'GET'));
    return result;
  }
  return { env, client, api, data, run };
}

test('observe the model route and scoped allowance, separate plan arithmetic from model and cash charges', async t => {
  const { run, api, data } = await setup(t);
  const r = await run({ workload, requiredPayer: 'connected_subscription', reasoningMode: 'high' });
  assert.deepEqual([r.paidBy, r.payerMatches, r.reasoningModeSupported, r.flexSupported, r.flexSelectable],
    ['capy_credits', false, true, true, false]);
  assert.deepEqual([r.modelChargeUsd, r.connectedSubscriptionQuota, r.actualChargeUsd, r.spendingAuthorized, r.workStarted],
    [null, null, null, false, false]);
  const c = r.cloud;
  assert.deepEqual([c.peakRamGb, c.freeRamGb, c.machineMinutes, c.machineListPriceUsd, c.allowance.remaining,
    c.estimatedExtraMinutes, c.estimatedCreditUseUsd, c.reserved], [128, null, 960, 1.6, 480, 480, 0.8, false]);
  assert.deepEqual(api.calls.map(r => r.path), ['/api/v1/projects/' + HARBOR, '/api/v1/models', '/api/v1/usage/balance']);
  data.models.items = [{ ...model, route: 'member_seat', flex: undefined }];
  const again = await run({ workload: { ...workload, machine_count: 1 } });
  assert.equal(again.flexSupported, null);
  assert.equal(again.cloud.allowance.cached, true);
  assert.equal(again.cloud.estimatedCreditUseUsd, 0);
  assert.equal(api.calls.filter(r => r.path.endsWith('balance')).length, 1);
});

for (const kind of ['not_reported', 'unavailable', 'reset']) test('keep projected overage unknown when allowance is ' + kind, async t => {
  const { run, data } = await setup(t);
  if (kind === 'not_reported') data.balance.included = [];
  if (kind === 'unavailable') data.balance = new Response('private error', { status: 503 });
  if (kind === 'reset') data.balance.included[0].resetsAt = new Date(Date.now() + 60000).toISOString();
  const { cloud } = await run({ workload });
  assert.equal(cloud.allowance.status, kind === 'reset' ? 'reported' : kind);
  assert.deepEqual([cloud.estimatedExtraMinutes, cloud.estimatedCreditUseUsd], [null, null]);
  if (kind === 'reset') assert.equal(cloud.resetInWindow, true);
});

test('project-restricted profiles never fetch fleet balance or organization Docks', async t => {
  const { env, run, client, api } = await setup(t, 'kiwi_crew');
  env.CAPY_EXECUTION_TARGETS_ENABLED = 'true';
  assert.equal((await client.catalog()).some(t => t.name === 'capy_docks_list'), false);
  assert.equal((await run({ dock: { id: dock.id } })).error.code, 'invalid_arguments');
  assert.equal((await run({ projectId: HOME })).error.code, 'project_not_permitted');
  assert.equal(api.calls.length, 0);
  const r = await run({ workload });
  assert.equal(r.cloud.allowance.status, 'not_exposed');
  assert.equal(r.cloud.estimatedCreditUseUsd, null);
  assert.deepEqual(api.calls.map(r => r.path), ['/api/v1/projects/' + HARBOR, '/api/v1/models']);
});

test('Dock reads are independent of placement and the planner, including opt-out and malformed settings', async t => {
  const { env, client, api, run } = await setup(t);
  env.CAPY_OPTIONAL_WRITES = 'capy_automation_update';
  env.CAPY_WORK_OVERVIEW_ENABLED = 'TRUE';
  const catalog = await client.catalog();
  const schema = name => catalog.find(t => t.name === name).inputSchema.properties;
  assert.equal(catalog.some(t => t.name === name), false);
  assert.equal(schema('capy_thread_create').dock, undefined);
  assert.equal(schema('capy_automation_update').dock, undefined);
  const listed = await client.tool('capy_docks_list');
  assert.equal(listed.structuredContent.docks[0].id, dock.id);
  assert.doesNotMatch(JSON.stringify(listed), /private/);
  env.CAPY_WORK_OVERVIEW_ENABLED = 'true';
  env.CAPY_DOCK_READS_ENABLED = 'TRUE';
  env.RESOURCE_PLANNING_ENABLED = 'false';
  assert.equal((await client.catalog()).some(t => t.name === 'capy_docks_list'), false);
  for (const arg of [{ workload }, { dock: { id: dock.id } }, { authorized: true }]) assert.equal((await run(arg)).error.code, 'invalid_arguments');
  assert.equal(api.calls.length, 1);
});

test('an exact Dock request reports paused, disconnected, missing and source restrictions without rerouting', async t => {
  const { run, data, api } = await setup(t);
  const read = async (id = dock.id, source = 'api') => (await run({ dock: { id, source } })).dock;
  assert.equal((await run({ workload, dock: { id: dock.id } })).error.code, 'invalid_arguments');
  assert.equal(api.calls.length, 0);
  assert.equal((await read()).available, true);
  assert.equal((await read(dock.id, 'automation_event')).reason, 'source_not_allowed');
  assert.equal((await read('missing')).available, null);
  for (const [change, reason] of [[{ paused: true }, 'paused'], [{ online: false }, 'offline'], [{ verified: false }, 'unverified'],
    [{ state: 'revoked' }, 'revoked'], [{ available: false }, 'unavailable']]) {
    data.docks.docks = [{ ...dock, ...change }];
    const r = await read();
    assert.deepEqual([r.reason, r.available, r.reserved, r.fallbackSelected, r.projectAccess],
      [reason, false, false, false, 'not_verified']);
  }
  assert.ok(!api.calls.some(r => r.path.includes('usage')));
});

test('pool readiness checks actual members and declines ambiguous or inconsistent catalogs', async t => {
  const { run, data } = await setup(t);
  const check = () => run({ dock: { id: pool.id } });
  data.docks.docks.push({ ...dock, id: 'dock_b', paused: true });
  data.docks.pools[0] = { ...pool, onlineCount: 2, dockIds: [dock.id, 'dock_b'] };
  const { dock: result } = await check();
  assert.deepEqual([result.members, result.eligible, result.available], [2, 1, true]);
  data.docks.docks[0].available = false;
  assert.equal((await check()).dock.reason, 'no_available_member_for_source');
  data.docks.docks.pop();
  assert.equal((await check()).error.code, 'unverifiable_answer');
  data.docks.docks.push({ ...dock, id: pool.id });
  assert.equal((await check()).error.code, 'unverifiable_answer');
});

test('read schedule timing and optional Flex capability without exposing credentials, prompt or webhook', async t => {
  const { client, data, env } = await setup(t);
  const id = 'automation_test';
  data[id] = { id, projectId: HARBOR, name: 'Report', description: null, enabled: true, deleted: false, prompt: 'private prompt',
    triggers: [{ type: 'schedule', exact_time: true }, { type: 'webhook', url: 'private URL' },
      { type: 'schedule', exact_time: false }, { type: 'schedule' }], nextRunAt: reset };
  const get = async () => (await client.tool('capy_automation_get', { automationId: id })).structuredContent;
  data[id].disabledReason = 'run_as_unavailable';
  data.runs = { items: [{ id: 'run_a', automationId: id, status: 'failed', jamId: null,
    createdAt: '2026-01-01T00:00:00Z', startedAt: '2026-01-01T00:00:32Z', failure: 'private error' }] };
  const evidence = (await client.tool('bridge_automation_run_evidence', { automationId: id, runId: 'run_a' })).structuredContent;
  assert.equal(evidence.currentSchedule.disabledReason, 'run_as_unavailable');
  assert.equal(evidence.run.createdToStartMs, 32000);
  assert.equal(evidence.run.failureReported, true);
  assert.doesNotMatch(JSON.stringify(evidence), /private/);
  const r = await get();
  assert.deepEqual(r.schedules, [{ exactTime: true }, { exactTime: false }, { exactTime: null }]);
  assert.deepEqual(evidence.currentSchedule.schedules, r.schedules);
  assert.equal(r.nextRunAt, reset);
  assert.doesNotMatch(JSON.stringify(r), /private|trigger|prompt/);
  assert.equal((await client.tool('capy_models_list')).structuredContent.items[0].modes.flex, true);
  env.CAPY_WORK_OVERVIEW_ENABLED = 'false';
  assert.equal((await get()).schedules, undefined);
  assert.equal((await client.tool('capy_models_list')).structuredContent.items[0].modes.flex, undefined);
});

test('observed Flex and schedule fields do not become writable when machine and model choice are enabled', async t => {
  const { client, env, api } = await setup(t);
  env.CAPY_THREAD_CHOICE_ENABLED = 'true';
  env.CAPY_EXECUTION_TARGETS_ENABLED = 'true';
  env.CAPY_OPTIONAL_WRITES = 'capy_automation_update';
  const catalog = await client.catalog();
  const fields = name => catalog.find(t => t.name === name).inputSchema.properties;
  assert.ok(fields('capy_thread_create').dock);
  assert.deepEqual(Object.keys(fields('capy_thread_create').model.properties.modes.properties).sort(), ['fast', 'pro', 'ultrafast']);
  assert.equal(fields('capy_automation_update').triggers, undefined);
  const attempt = await client.tool('capy_thread_create', { requestId: 'test_id', projectId: HARBOR,
    message: 'fixture', model: { modelId: model.id, modes: { flex: true } } });
  assert.equal(attempt.structuredContent.error.code, 'invalid_arguments');
  assert.equal(api.calls.length, 0);
});

test('put only known permission, plan and mirrored-crew refusal codes into tool errors', async t => {
  const { client, api } = await setup(t);
  for (const [status, tag, detail] of [[403, 'Forbidden', { required: 'captain_admin' }],
    [402, 'PaidFeatureUnavailable', { feature: 'docks' }], [409, 'CrewRefused', { reason: 'mirrored' }],
    [403, 'Forbidden', {}]]) {
    const body = { _tag: 'capy/' + tag, required: 'private scope', message: 'private detail', ...detail };
    api.intercept(() => Response.json(body, { status }));
    const result = (await client.tool('capy_docks_list')).structuredContent;
    assert.deepEqual(result.error, { code: 'upstream_http_error', status, tag: body._tag, ...detail });
  }
});

test('a catalog default outside the connection and an unlisted current model never imply subscription coverage', async t=>{
  const {run,data,client}=await setup(t);
  data.models.default={modelId:'example/default',source:'org'};
  const catalog=(await client.tool('capy_models_list')).structuredContent;
  assert.equal(catalog.defaultBilling.paidBy,'unknown');
  assert.match(catalog.defaultBilling.warning,/unconfirmed/);
  const missing=await run({modelId:'example/current'});
  assert.equal(missing.subscriptionCoverage,'unknown');
  assert.equal(missing.payerMatches,null);
  assert.match(missing.billingWarning,/unconfirmed/);
  assert.deepEqual(missing.defaultBilling,catalog.defaultBilling);
  const credits=await run({requiredPayer:'connected_subscription'});
  assert.equal(credits.subscriptionCoverage,'different_payer');
  assert.match(credits.billingWarning,/Capy credits/);
  assert.match(credits.billingWarning,/requested payer/);
  assert.equal(credits.spendingAuthorized,false);
  const ready=(await client.tool('bridge_model_readiness',{projectId:HARBOR,modelId:model.id})).structuredContent;
  assert.match(ready.billingWarning,/Capy credits/);
  assert.equal(ready.workStarted,false);
});

test('only one exact subscription route counts, independently of requested payer and unreported quota', async t=>{
  const {run,data}=await setup(t);
  const seat={...model,route:'member_seat'};
  data.models={items:[seat],default:{modelId:seat.id,source:'personal'}};
  const yes=await run({requiredPayer:'connected_subscription'});
  assert.equal(yes.subscriptionCoverage,'reported');
  assert.equal(yes.billingWarning,null);
  assert.equal(yes.defaultBilling.warning,null);
  assert.equal(yes.connectedSubscriptionQuota,null);
  assert.equal(yes.spendingAuthorized,false);
  assert.match((await run({requiredPayer:'capy_credits'})).billingWarning,/requested payer/);
  for(const items of [[seat,model],[{...model,route:'future'}],[]]) {
    data.models.items=items;
    const uncertain=await run();
    assert.equal(uncertain.paidBy,'unknown');
    assert.match(uncertain.billingWarning,/unconfirmed/);
    assert.match(uncertain.defaultBilling.warning,/unconfirmed/);
  }
});
