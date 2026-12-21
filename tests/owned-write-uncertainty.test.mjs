// An owned write tells the caller whether it may have reached Capy, on its first answer and on every replay.
import test from 'node:test';
import assert from 'node:assert/strict';
import { identityEnvironment, fakeIdentityCapy, connection, HARBOR } from './identity-fixtures.mjs';

async function owned(t) {
  const env = identityEnvironment(true), f = fakeIdentityCapy(t), crew = await connection(env, 'tundra_crew');
  const { worker_id, worker_token } = (await crew.tool('bridge_worker_register', { name: 'Build', role: 'orchestrator' })).structuredContent;
  const threadId = 'thread_harbor';
  f.threads.set(threadId, { projectId: HARBOR, messages: [] });
  await crew.tool('bridge_owner_claim', { worker_id, worker_token, resource_kind: 'thread', resource_id: threadId });
  const args = { threadId, text: 'Continue', clientKey: 'send-1', bridge_owner: { worker_id, worker_token, epoch: 1, request_id: 'send-1' } };
  return { env, f, send: () => crew.tool('capy_message_send', args) };
}

test('a replayed owned write that may have landed still says so', async t => {
  const { f, send } = await owned(t);
  f.intercept(c => c.method === 'POST' ? Response.json({ message: 'private' }, { status: 503 }) : null);
  assert.equal((await send()).structuredContent.error.writeMayHaveSucceeded, true);
  const replay = await send();
  assert.equal(replay.isError, true);
  assert.deepEqual(replay.structuredContent.error, { code: 'ownership_operation_pending', operation_id: replay.structuredContent.error.operation_id,
    state: 'uncertain', writeMayHaveSucceeded: true });
  assert.equal(f.calls.filter(c => c.method === 'POST').length, 1, 'the replay sends nothing');
});

test('a write Capy accepted whose settlement then fails is reported as possibly applied', async t => {
  const { env, f, send } = await owned(t);
  const prepare = env.DB.prepare;
  f.intercept(call => {
    if (call.method !== 'POST') return null;
    env.DB.prepare = query => {
      if (query.startsWith('UPDATE ownership_operations SET state=')) throw new Error('database unavailable');
      return prepare(query);
    };
    return Response.json({ id: 'message_sent', deduped: false });
  });
  const error = (await send()).structuredContent.error;
  env.DB.prepare = prepare;
  assert.equal(error.code, 'ownership_settlement_pending');
  assert.equal(error.writeMayHaveSucceeded, true);
});

test('a write whose dispatch threw is reported as possibly applied', async t => {
  const { env, f, send } = await owned(t);
  f.intercept(call => call.method === 'POST' ? { get ok() { throw new Error('private failure'); } } : null);
  const error = (await send()).structuredContent.error;
  assert.equal(error.code, 'ownership_operation_uncertain');
  assert.equal(error.writeMayHaveSucceeded, true);
  assert.equal(env.DB.raw.prepare('SELECT state FROM ownership_operations').get().state, 'uncertain');
});

test('replaying an owned write Capy refused is an error, never a success', async t => {
  const { f, send } = await owned(t);
  f.intercept(c => c.method === 'POST' ? Response.json({ message: 'private' }, { status: 409 }) : null);
  assert.equal((await send()).isError, true);
  const replay = await send();
  assert.equal(replay.isError, true);
  const error = replay.structuredContent.error;
  assert.equal(error.code, 'ownership_operation_not_applied');
  assert.equal(error.ownership.state, 'not_applied');
  assert.equal(error.read_resource_for_current_state, true);
  assert.equal(Object.hasOwn(error, 'writeMayHaveSucceeded'), false);
  assert.equal(f.calls.filter(c => c.method === 'POST').length, 1);
});
