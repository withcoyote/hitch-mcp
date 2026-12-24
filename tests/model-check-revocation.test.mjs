import test from 'node:test';
import assert from 'node:assert/strict';
import { identityEnvironment as fixture, fakeIdentityCapy, connection, HARBOR } from './identity-fixtures.mjs';

const identityEnvironment = ownership => ({ ...fixture(ownership), CAPY_THREAD_CHOICE_ENABLED: 'true' });

const catalog = { items: [{ id: 'anthropic/model-a', name: 'A', route: 'member_seat', reasoningModes: ['high'], fast: true, pro: false, ultrafast: false }],
  default: { modelId: 'anthropic/model-a', source: 'org' } };
const posts = f => f.calls.filter(c => c.method === 'POST' && c.path === '/api/v1/threads');

function revokeDuringModelRead(f, env, grant) {
  f.intercept(async call => {
    if (call.method === 'GET' && call.path === '/api/v1/models') {
      await env.DB.prepare('DELETE FROM oauth_tokens WHERE grant_id=?').bind(grant).run();
      return Response.json(catalog);
    }
    if (call.method === 'POST' && call.path === '/api/v1/threads') return Response.json({ id: 'thread_created', projectId: HARBOR });
    return null;
  });
}

test('a thread create with a model reads the catalog once and then creates', async t => {
  const env = identityEnvironment(false), f = fakeIdentityCapy(t), full = await connection(env, 'legacy');
  f.intercept(call => call.path === '/api/v1/models' ? Response.json(catalog)
    : call.method === 'POST' && call.path === '/api/v1/threads' ? Response.json({ id: 'thread_created', projectId: HARBOR }) : null);
  const answer = await full.tool('capy_thread_create', { projectId: HARBOR, requestId: 'r1', message: 'go', model: { modelId: 'anthropic/model-a' } });
  assert.equal(answer.isError, undefined);
  assert.deepEqual(f.calls.map(c => c.method + ' ' + c.path), ['GET /api/v1/models', 'POST /api/v1/threads']);
  assert.deepEqual(posts(f)[0].body.model, { modelId: 'anthropic/model-a' });
});

test('a sign-in revoked during the model check sends no thread create', async t => {
  const env = identityEnvironment(false), f = fakeIdentityCapy(t), full = await connection(env, 'legacy');
  revokeDuringModelRead(f, env, full.grant);
  const answer = await full.tool('capy_thread_create', { projectId: HARBOR, requestId: 'r1', message: 'go', model: { modelId: 'anthropic/model-a' } });
  assert.deepEqual(answer.structuredContent.error, { code: 'identity_unavailable' });
  assert.equal(posts(f).length, 0);
});

test('an owned thread create whose sign-in is revoked during the model check sends nothing and holds no project', async t => {
  const env = identityEnvironment(true), f = fakeIdentityCapy(t), crew = await connection(env, 'tundra_crew');
  const worker = (await crew.tool('bridge_worker_register', { name: 'Build', role: 'orchestrator' })).structuredContent;
  revokeDuringModelRead(f, env, crew.grant);
  const answer = await crew.tool('capy_thread_create', { projectId: HARBOR, requestId: 'create-1', message: 'Build',
    model: { modelId: 'anthropic/model-a' }, bridge_owner: { worker_id: worker.worker_id, worker_token: worker.worker_token, request_id: 'create-1' } });
  assert.equal(answer.isError, true);
  assert.equal(answer.structuredContent.error.writeMayHaveSucceeded, undefined);
  assert.equal(posts(f).length, 0);
  const open = await env.DB.prepare("SELECT COUNT(*) AS n FROM ownership_creations WHERE state IN ('admitted','dispatched','uncertain')").first();
  assert.equal(open.n, 0);
});

test('an owned thread create with an unlisted model is refused before any ownership intent', async t => {
  const env = identityEnvironment(true), f = fakeIdentityCapy(t), crew = await connection(env, 'tundra_crew');
  const worker = (await crew.tool('bridge_worker_register', { name: 'Build', role: 'orchestrator' })).structuredContent;
  f.intercept(call => call.path === '/api/v1/models' ? Response.json(catalog) : null);
  const answer = await crew.tool('capy_thread_create', { projectId: HARBOR, requestId: 'create-2', message: 'Build',
    model: { modelId: 'anthropic/model-z' }, bridge_owner: { worker_id: worker.worker_id, worker_token: worker.worker_token, request_id: 'create-2' } });
  assert.deepEqual(answer.structuredContent.error, { code: 'invalid_arguments', reason: 'model_not_available' });
  assert.equal(posts(f).length, 0);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM ownership_creations').first()).n, 0);
});

test('a model ID with conflicting payer routes cannot start a thread or reserve an ownership intent', async t => {
  const env = identityEnvironment(true), f = fakeIdentityCapy(t), crew = await connection(env, 'tundra_crew');
  const worker = (await crew.tool('bridge_worker_register', { name: 'Build', role: 'orchestrator' })).structuredContent;
  const row = catalog.items[0];
  f.intercept(call => call.path === '/api/v1/models' ? Response.json({ items: [row, { ...row, route: 'capy' }] })
    : call.method === 'POST' && call.path === '/api/v1/threads' ? Response.json({ id: 'thread_mock', projectId: HARBOR }) : null);
  const answer = await crew.tool('capy_thread_create', { projectId: HARBOR, requestId: 'ambiguous-model', message: 'Build',
    model: { modelId: row.id }, bridge_owner: { worker_id: worker.worker_id, worker_token: worker.worker_token, request_id: 'ambiguous-model' } });
  assert.deepEqual(answer.structuredContent?.error, { code: 'model_check_unavailable', reason: 'ambiguous_model_id' });
  assert.deepEqual(f.calls.map(c => c.method + ' ' + c.path), ['GET /api/v1/models']);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM ownership_creations').first()).n, 0);
});

test('the thread choice can be allowed for named profiles only, and a refused choice reads nothing and records nothing', async t => {
  const env = { ...fixture(true), CAPY_THREAD_CHOICE_ENABLED: '["kiwi_crew"]' }, f = fakeIdentityCapy(t);
  const kiwi = await connection(env, 'kiwi_crew'), crew = await connection(env, 'tundra_crew');
  f.intercept(call => call.path === '/api/v1/models' ? Response.json(catalog)
    : call.method === 'POST' && call.path === '/api/v1/threads' ? Response.json({ id: 'thread_created', projectId: HARBOR }) : null);
  const fields = async c => Object.keys((await c.catalog()).find(tool => tool.name === 'capy_thread_create').inputSchema.properties);
  assert.ok((await fields(kiwi)).includes('machineSize'));
  assert.ok(!(await fields(crew)).includes('machineSize') && !(await fields(crew)).includes('model'));
  const worker = (await crew.tool('bridge_worker_register', { name: 'Build', role: 'orchestrator' })).structuredContent;
  for (const extra of [{ model: { modelId: 'anthropic/model-a' } }, { machineSize: 'bigguy' }]) {
    const answer = await crew.tool('capy_thread_create', { projectId: HARBOR, requestId: 'create-3', message: 'Build', ...extra,
      bridge_owner: { worker_id: worker.worker_id, worker_token: worker.worker_token, request_id: 'create-3' } });
    assert.equal(answer.isError, true);
  }
  assert.equal(f.calls.length, 0, 'no catalog read and no create');
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM ownership_creations').first()).n, 0);
});
