// Tests for coverage gaps found by the round-1 test-gaps audit (#2, #5-#9, #14).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { environment } from './d1.mjs';
import { identityEnvironment, connection, fakeIdentityCapy, HARBOR, HOME } from './identity-fixtures.mjs';
import { OwnershipError } from '../src/ownership.mjs';
import { continuityTools } from '../src/continuity.mjs';
import { rpc, tokens, SECRET } from './helpers.mjs';
import { subscribeCrew, unsubscribeCrew, CREW_EVENT } from '../src/crew-events.mjs';
import { tickWorkFeedback } from '../src/work-feedback.mjs';
import { position } from '../src/threads.mjs';

const error = body => body.structuredContent?.error;

test('an owned thread create whose model catalog cannot be checked records no intent and leaves the project open', async t => {
  const env = { ...identityEnvironment(), CAPY_THREAD_CHOICE_ENABLED: 'true' }, f = fakeIdentityCapy(t), crew = await connection(env, 'tundra_crew');
  const a = await crew.worker('Build');
  f.intercept(call => {
    if (call.path === '/api/v1/models') return new Response('unavailable', { status: 503 });
    if (call.path === '/api/v1/threads' && call.method === 'POST') return Response.json({ id: 'thread_created', projectId: HARBOR });
    return null;
  });
  const refused = await crew.tool('capy_thread_create', { projectId: HARBOR, requestId: 'create-model', message: 'Build',
    model: { modelId: 'anthropic/model-a' }, bridge_owner: { worker_id: a.worker_id, worker_token: a.worker_token, request_id: 'create-model' } });
  assert.deepEqual(error(refused), { code: 'model_check_unavailable' });
  assert.equal(refused.structuredContent.bridge_creation, undefined);
  assert.equal(f.calls.filter(c => c.method === 'POST' && c.path === '/api/v1/threads').length, 0);
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM ownership_creations').get().n, 0);
  const created = await crew.tool('capy_thread_create', { projectId: HARBOR, requestId: 'create-next', message: 'Second',
    bridge_owner: { worker_id: a.worker_id, worker_token: a.worker_token, request_id: 'create-next' } });
  assert.equal(created.isError, undefined, JSON.stringify(created));
  assert.equal(created.structuredContent.bridge_creation.state, 'applied');
  assert.equal(created.structuredContent.bridge_ownership.worker_id, a.worker_id);
});

test('a claimed task can be failed through MCP, notifies its requester once and is never claimable again', async t => {
  const env = identityEnvironment(), f = fakeIdentityCapy(t), conn = await connection(env, 'tundra_crew');
  const lead = await conn.worker('Lead'), target = await conn.worker('Target');
  const proof = w => ({ worker_id: w.worker_id, worker_token: w.worker_token });
  const enqueued = await conn.tool('bridge_task_enqueue', { ...proof(lead), target_worker_id: target.worker_id, request_id: 'fail-1', prompt: 'Do the work' });
  assert.equal(enqueued.isError, undefined, JSON.stringify(enqueued));
  const job = enqueued.structuredContent;
  const claimed = await conn.tool('bridge_task_claim', { ...proof(target), job_id: job.job_id, lease_seconds: 300 });
  assert.equal(claimed.isError, undefined, JSON.stringify(claimed));
  const lease = claimed.structuredContent.lease_token;
  const failed = await conn.tool('bridge_task_fail', { ...proof(target), job_id: job.job_id, lease_token: lease, result: 'Blocked on missing access.' });
  assert.equal(failed.isError, undefined, JSON.stringify(failed));
  assert.equal(failed.structuredContent.state, 'failed');
  assert.equal(failed.structuredContent.result, 'Blocked on missing access.');
  const notices = env.DB.raw.prepare('SELECT worker_id,kind FROM crew_notifications WHERE job_id=?').all(job.job_id);
  assert.deepEqual(notices.map(n => ({ ...n })), [{ worker_id: lead.worker_id, kind: 'task_result' }]);
  const repeat = await conn.tool('bridge_task_fail', { ...proof(target), job_id: job.job_id, lease_token: lease, result: 'Blocked on missing access.' });
  assert.equal(repeat.structuredContent.state, 'failed');
  const changed = await conn.tool('bridge_task_fail', { ...proof(target), job_id: job.job_id, lease_token: lease, result: 'A different explanation.' });
  assert.equal(error(changed)?.code, 'lease_unavailable_or_result_conflict');
  const retry = await conn.tool('bridge_task_claim', { ...proof(target), job_id: job.job_id, lease_seconds: 300 });
  assert.equal(error(retry)?.code, 'job_not_claimable');
  const read = await conn.tool('bridge_task_get', { ...proof(lead), job_id: job.job_id });
  assert.equal(read.structuredContent.result, 'Blocked on missing access.');
});

test('a delegated task can be failed through MCP and notifies its requester once', async t => {
  const env = identityEnvironment();
  env.CREW_CONNECTION_DELEGATION_ENABLED = 'true';
  env.DB.raw.exec(readFileSync(new URL('../crew-connection-delegation-schema.sql', import.meta.url), 'utf8'));
  t.after(() => env.DB.raw.close());
  const f = fakeIdentityCapy(t), conn = await connection(env, 'tundra_crew');
  const lead = await conn.worker('Lead'), target = await conn.worker('Target');
  const proof = w => ({ worker_id: w.worker_id, worker_token: w.worker_token });
  const delegate = await conn.tool('bridge_worker_delegate_connection', { ...proof(target), permissions: ['read', 'claim', 'finish'],
    acknowledgement: 'allow_this_connection_to_act_as_this_worker' });
  assert.equal(delegate.isError, undefined, JSON.stringify(delegate));
  const enqueued = await conn.tool('bridge_task_enqueue', { ...proof(lead), target_worker_id: target.worker_id, request_id: 'dfail-1', prompt: 'Delegated work' });
  const job = enqueued.structuredContent;
  const claimed = await conn.tool('bridge_connection_task_claim', { worker_id: target.worker_id, job_id: job.job_id, request_id: 'claim-1', lease_seconds: 300 });
  assert.equal(claimed.isError, undefined, JSON.stringify(claimed));
  const lease = claimed.structuredContent.lease_token;
  const failed = await conn.tool('bridge_connection_task_fail', { worker_id: target.worker_id, job_id: job.job_id, lease_token: lease, result: 'Could not complete.' });
  assert.equal(failed.isError, undefined, JSON.stringify(failed));
  assert.equal(failed.structuredContent.state, 'failed');
  assert.equal(failed.structuredContent.result, 'Could not complete.');
  const notices = env.DB.raw.prepare('SELECT worker_id,kind FROM crew_notifications WHERE job_id=?').all(job.job_id);
  assert.deepEqual(notices.map(n => ({ ...n })), [{ worker_id: lead.worker_id, kind: 'task_result' }]);
  const repeat = await conn.tool('bridge_connection_task_fail', { worker_id: target.worker_id, job_id: job.job_id, lease_token: lease, result: 'Could not complete.' });
  assert.equal(repeat.structuredContent.state, 'failed');
  const changed = await conn.tool('bridge_connection_task_fail', { worker_id: target.worker_id, job_id: job.job_id, lease_token: lease, result: 'Changed.' });
  assert.equal(error(changed)?.code, 'lease_unavailable_or_result_conflict');
  const read = await conn.tool('bridge_connection_task_get', { worker_id: target.worker_id, job_id: job.job_id });
  assert.equal(read.structuredContent.result, 'Could not complete.');
});

test('the MCP cancel handoff and cancel admission tools cancel only the caller-owned record', async t => {
  const env = identityEnvironment(), f = fakeIdentityCapy(t), conn = await connection(env, 'tundra_crew');
  f.threads.set('thread_harbor', { projectId: HARBOR, messages: [] });
  const a = await conn.worker('Lead'), b = await conn.worker('Other');
  const proof = w => ({ worker_id: w.worker_id, worker_token: w.worker_token });
  const resource = { resource_kind: 'thread', resource_id: 'thread_harbor' };
  const claimed = await conn.tool('bridge_owner_claim', { ...resource, ...proof(a) });
  assert.equal(claimed.isError, undefined, JSON.stringify(claimed));
  const offered = await conn.tool('bridge_owner_offer_handoff', { ...resource, ...proof(a), epoch: 1, target_identity_id: 'tundra_crew',
    target_worker_id: b.worker_id, request_id: 'handoff-1' });
  assert.equal(offered.isError, undefined, JSON.stringify(offered));
  const handoffId = offered.structuredContent.handoff_id;
  const cancelledHandoff = await conn.tool('bridge_owner_cancel_handoff', { ...resource, ...proof(a), epoch: 1, handoff_id: handoffId });
  assert.equal(cancelledHandoff.isError, undefined, JSON.stringify(cancelledHandoff));
  assert.deepEqual(cancelledHandoff.structuredContent, { handoff_id: handoffId, state: 'cancelled' });
  assert.equal(env.DB.raw.prepare('SELECT state FROM ownership_handoffs WHERE id=?').get(handoffId).state, 'cancelled');
  const owner = env.DB.raw.prepare('SELECT * FROM ownership_resources WHERE resource_id=?').get('thread_harbor');
  const at = Date.now();
  env.DB.raw.prepare(`INSERT INTO ownership_operations
    (id,namespace,resource_kind,resource_id,epoch,identity_id,grant_id,worker_id,request_id,request_hash,operation,token_hash,state,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run('ownop_audit_1', owner.namespace, 'thread', 'thread_harbor', 1,
    owner.owner_identity_id, owner.owner_grant_id, owner.owner_worker_id, 'request-1', 'hash', 'messages.send', 'token', 'admitted', at, at);
  const cancelledAdmission = await conn.tool('bridge_owner_cancel_admission', { ...resource, ...proof(a), epoch: 1, operation_id: 'ownop_audit_1' });
  assert.equal(cancelledAdmission.isError, undefined, JSON.stringify(cancelledAdmission));
  assert.deepEqual(cancelledAdmission.structuredContent, { operation_id: 'ownop_audit_1', state: 'not_applied' });
  assert.equal(env.DB.raw.prepare('SELECT state FROM ownership_operations WHERE id=?').get('ownop_audit_1').state, 'not_applied');
  const again = await conn.tool('bridge_owner_cancel_admission', { ...resource, ...proof(a), epoch: 1, operation_id: 'ownop_audit_1' });
  assert.equal(error(again)?.code, 'ownership_operation_not_cancellable');
});

test('a rejected time cursor falls back to the oldest page without waking on pre-claim history', async t => {
  const env = identityEnvironment(), f = fakeIdentityCapy(t), conn = await connection(env, 'tundra_crew');
  f.threads.set('thread_harbor', { projectId: HARBOR, messages: [] });
  const a = await conn.worker('Research');
  const subscription = await subscribeCrew(conn.resolved, conn.grant, { name: CREW_EVENT,
    arguments: { worker_id: a.worker_id, worker_token: a.worker_token },
    delivery: { mode: 'webhook', url: 'https://connectors.api.openai.com/callbacks/research', secret: SECRET } });
  const claimed = await conn.tool('bridge_owner_claim', { resource_kind: 'thread', resource_id: 'thread_harbor',
    worker_id: a.worker_id, worker_token: a.worker_token });
  assert.equal(claimed.isError, undefined, JSON.stringify(claimed));
  const ownerRow = env.DB.raw.prepare('SELECT * FROM ownership_resources WHERE resource_id=?').get('thread_harbor');
  const floor = ownerRow.updated_at;
  f.threads.get('thread_harbor').messages.push(
    { id: position(floor - 5000), source: 'assistant', text: 'pre-claim private reply', createdAt: new Date(floor - 5000).toISOString() },
    { id: position(floor + 5000), source: 'assistant', text: 'post-claim reply', createdAt: new Date(floor + 5000).toISOString() });
  let rejected = 0;
  f.intercept(call => {
    if (call.path.endsWith('/threads/thread_harbor/messages') && new URLSearchParams(call.query).has('after')) {
      rejected += 1;
      return new Response(null, { status: 422 });
    }
    return null;
  });
  await tickWorkFeedback(conn.resolved);
  assert.equal(rejected, 1);
  const messageCalls = f.calls.filter(call => call.path.endsWith('/threads/thread_harbor/messages'));
  assert.equal(messageCalls.length, 2);
  assert.equal(messageCalls[0].query.includes('after='), true);
  assert.equal(messageCalls[1].query.includes('after='), false);
  const callbacks = f.callbacks.filter(x => x.body.name === CREW_EVENT);
  assert.equal(callbacks.length, 1);
  assert.equal(callbacks[0].body.data.worker_id, a.worker_id);
  assert.equal(JSON.stringify(callbacks[0]).includes('pre-claim private reply'), false);
  const notification = env.DB.raw.prepare('SELECT changes FROM work_feedback_notifications').get();
  const changes = JSON.parse(notification.changes);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].message_id, position(floor + 5000));
  assert.equal(JSON.stringify(callbacks[0]).includes('post-claim reply'), false);
  assert.equal(JSON.stringify(callbacks[0]).includes(position(floor + 5000)), false);
  assert.ok(subscription.id);
});

test('continuity maps thrown access and ownership refusals to fixed codes without leaking details', async t => {
  const env = { ...identityEnvironment(), CONTINUITY_ENABLED: 'true', OWNERSHIP_ENABLED: 'true' };
  const f = fakeIdentityCapy(t), kiwi = await connection(env, 'kiwi_crew');
  const issue = { id: 'issue_1', code: 'ABC-1', projectId: HOME, title: 'Home issue' };
  let commentRun = async () => { throw new Error('private failure detail'); };
  const fakeTools = [
    { name: 'capy_issue_get', inputSchema: { properties: {} }, run: async () => ({ structuredContent: issue }) },
    { name: 'capy_issue_comments', inputSchema: { properties: {} }, run: async () => ({ structuredContent: { items: [] } }) },
    { name: 'capy_issue_comment', inputSchema: { properties: { bridge_owner: {} } }, run: (...args) => commentRun(...args) },
  ];
  const tools = Object.fromEntries(continuityTools(kiwi.resolved, fakeTools).map(tool => [tool.name, tool]));
  const resumed = await tools.bridge_resume_issue.run(kiwi.resolved, { code: 'ABC-1' }, kiwi.grant);
  assert.deepEqual(error(resumed), { code: 'project_not_permitted' });
  assert.equal(JSON.stringify(resumed).includes('Home issue'), false);
  const checkpoint = { objective: 'Objective', status: 'active', summary: 'Summary', next_steps: ['Next'] };
  commentRun = async () => { throw new OwnershipError('ownership_mutation_refused'); };
  const refused = await tools.bridge_issue_checkpoint.run(kiwi.resolved, { code: 'ABC-1', checkpoint,
    bridge_owner: { worker_id: 'wrk_' + 'a'.repeat(24), worker_token: 'b'.repeat(43), epoch: 1, request_id: 'r1' } }, kiwi.grant);
  assert.deepEqual(error(refused), { code: 'ownership_mutation_refused', writeMayHaveSucceeded: true });
  commentRun = async () => { throw new Error('private failure detail'); };
  const unknown = await tools.bridge_issue_checkpoint.run(kiwi.resolved, { code: 'ABC-1', checkpoint,
    bridge_owner: { worker_id: 'wrk_' + 'a'.repeat(24), worker_token: 'b'.repeat(43), epoch: 1, request_id: 'r1' } }, kiwi.grant);
  assert.deepEqual(error(unknown), { code: 'continuity_unavailable', writeMayHaveSucceeded: true });
  assert.equal(JSON.stringify([resumed, refused, unknown]).includes('private failure detail'), false);
});

test('unsubscribe without an id authenticates the worker and cancels only its exact subscription', async t => {
  const env = identityEnvironment(), f = fakeIdentityCapy(t), conn = await connection(env, 'tundra_crew');
  const a = await conn.worker('Research'), b = await conn.worker('Build');
  const callback = 'https://connectors.api.openai.com/callbacks/research';
  const proof = w => ({ worker_id: w.worker_id, worker_token: w.worker_token });
  const sa = await subscribeCrew(conn.resolved, conn.grant, { name: CREW_EVENT, arguments: proof(a), delivery: { mode: 'webhook', url: callback, secret: SECRET } });
  const sb = await subscribeCrew(conn.resolved, conn.grant, { name: CREW_EVENT, arguments: proof(b), delivery: { mode: 'webhook', url: 'https://connectors.api.openai.com/callbacks/build', secret: SECRET } });
  assert.deepEqual(await unsubscribeCrew(conn.resolved, conn.grant, { name: CREW_EVENT, arguments: proof(a),
    delivery: { mode: 'webhook', url: 'https://connectors.api.openai.com/callbacks/other' } }), {});
  await assert.rejects(unsubscribeCrew(conn.resolved, conn.grant, { name: CREW_EVENT, arguments: { ...proof(a), worker_token: 'x'.repeat(43) },
    delivery: { mode: 'webhook', url: callback } }), error => error.reason === 'worker_unavailable');
  const remaining = env.DB.raw.prepare('SELECT id FROM crew_subscriptions').all().map(row => row.id).sort();
  assert.ok(remaining.includes(sa.id) && remaining.includes(sb.id));
  await unsubscribeCrew(conn.resolved, conn.grant, { name: CREW_EVENT, arguments: proof(a), delivery: { mode: 'webhook', url: callback } });
  const after = env.DB.raw.prepare('SELECT id FROM crew_subscriptions').all().map(row => row.id);
  assert.deepEqual(after, [sb.id]);
});

test('grouped usage series pass and fail the advertised MCP input schema before any usage read', async t => {
  const env = { ...environment(), CAPY_USAGE_ENABLED: 'true', CAPY_USAGE_SCOPE_JSON: JSON.stringify({ mode: 'projects', projectIds: ['project_synthetic'] }) };
  t.after(() => env.DB.raw.close());
  const { body: signed } = await tokens(env), access = signed.access_token, sent = [];
  const listed = (await rpc(env, access, 'tools/list')).body.result.tools.find(x => x.name === 'capy_usage_series');
  assert.deepEqual(listed.inputSchema.properties.groupBy.items.enum, ['thread', 'item']);
  assert.equal(listed.inputSchema.properties.threadIds.maxItems, 16);
  const day = 86_400_000, end = Math.floor(Date.now() / day) * day;
  const from = new Date(end - 2 * day).toISOString(), to = new Date(end).toISOString();
  const dimensions = { threadId: 'jam_one', itemType: 'llm', itemId: 'model_a', model: 'model_a', label: 'Model A' };
  t.mock.method(globalThis, 'fetch', async address => {
    const url = new URL(address);
    sent.push(url);
    return Response.json({ currency: 'USD', from: url.searchParams.get('from'), to: url.searchParams.get('to'), granularity: 'day',
      groupBy: url.searchParams.getAll('groupBy'), cursor: null, items: [{ start: from, end: new Date(end - day).toISOString(), dimensions,
        llmDollars: 1, imageDollars: 0, vmDollars: 0, standaloneTokenFeeDollars: 0, billedDollars: 1,
        referenceDollars: { connectedSubscription: 0, byok: 0 }, tokens: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } }] });
  });
  const series = arguments_ => rpc(env, access, 'tools/call', { name: 'capy_usage_series', arguments: arguments_ }).then(x => x.body.result);
  const grouped = await series({ from, to, groupBy: ['thread', 'item'], threadIds: ['jam_one'] });
  assert.equal(grouped.isError, undefined, JSON.stringify(grouped));
  assert.deepEqual(sent.map(url => [url.searchParams.getAll('groupBy'), url.searchParams.getAll('threadIds')]), [[['thread', 'item'], ['jam_one']]]);
  assert.deepEqual(grouped.structuredContent.groups.map(group => group.dimensions.threadId), ['jam_one']);
  for (const invalid of [{ groupBy: ['user'] }, { groupBy: ['item', 'item'] }, { groupBy: 'item' },
    { threadIds: Array.from({ length: 17 }, (_, i) => 'jam_' + i) }, { threadIds: ['../x'] }]) {
    const refused = await series({ from, to, ...invalid });
    assert.deepEqual(error(refused), { code: 'invalid_arguments' }, JSON.stringify(invalid));
  }
  assert.equal(sent.length, 1);
});
