import test from 'node:test';
import assert from 'node:assert/strict';
import { ownershipFixture, PROJECT } from './ownership-fixtures.mjs';
import { ownerRecovery } from '../src/ownership-recovery.mjs';
import { OwnershipError, OWNER_RESOLUTION_MIN_AGE_MS, claimOwnership, offerOwnershipHandoff, ownershipRecord,
  ownerResolveUncertainMutation, runOwnedMutation } from '../src/ownership.mjs';
import { runOwnedCreation } from '../src/owned-creation.mjs';

const ORIGIN = 'https://bridge.example', PATH = '/owner-recovery', TEAM = 'https://resolve.cloudflareaccess.com';
const AUD = 'resolve-owner-audience', OWNER = 'owner@example.com';
const ITEM = { kind: 'thread', id: 'thread_held', project_id: PROJECT };
const pair = () => crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048,
  publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const ownerKey = await pair();
const jwk = { ...await crypto.subtle.exportKey('jwk', ownerKey.publicKey), kid: 'owner-resolve-test' };
const encoded = value => Buffer.from(JSON.stringify(value)).toString('base64url');
async function jwt(claims = {}) {
  const seconds = Math.floor(Date.now() / 1000), body = encoded({ alg: 'RS256', kid: jwk.kid }) + '.' +
    encoded({ iss: TEAM, aud: [AUD], email: OWNER, iat: seconds, nbf: seconds, exp: seconds + 3600, ...claims });
  return body + '.' + Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', ownerKey.privateKey, Buffer.from(body))).toString('base64url');
}
function hidden(html) {
  return Object.fromEntries([...html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)].map(match => [match[1], match[2]
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')]));
}
const worker = w => ({ worker_id: w.worker_id, worker_token: w.worker_token });
const mutationProof = (w, request_id) => ({ ...worker(w), epoch: 1, request_id });
const creationProof = (w, request_id) => ({ ...worker(w), request_id });
const comment = request_id => ({ request_id, operation: 'messages.send', input: { body: 'PRIVATE BODY' } });
const createThread = (requestId = 'caller_key') => ({ operation: 'threads.create', project_id: PROJECT,
  args: { projectId: PROJECT, requestId, message: 'PRIVATE CREATE PROMPT' } });
const timeout = async () => { throw new Error('timeout'); };

async function fixture(t) {
  const f = await ownershipFixture(t, worker);
  Object.assign(f.root, { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, OWNER_EMAIL: OWNER });
  f.capy = { requests: [], item: { id: 'thread_created', projectId: PROJECT } };
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    if (String(url) === TEAM + '/cdn-cgi/access/certs') return Response.json({ keys: [jwk] });
    assert.equal(new URL(url).hostname, 'api.capy.ai');
    assert.equal(options.method ?? 'GET', 'GET', 'resolution never writes upstream');
    f.capy.requests.push({ url: String(url), auth: options.headers.Authorization });
    return f.capy.status ? Response.json({}, { status: f.capy.status }) : Response.json(f.capy.item);
  });
  f.logs = [];
  t.mock.method(console, 'log', line => f.logs.push(line));
  const db = f.root.DB.raw;
  f.operation = () => db.prepare('SELECT * FROM ownership_operations ORDER BY created_at LIMIT 1').get();
  f.creation = () => db.prepare('SELECT * FROM ownership_creations ORDER BY created_at LIMIT 1').get();
  f.age = (table, ms = OWNER_RESOLUTION_MIN_AGE_MS + 60_000) =>
    db.prepare(`UPDATE ${table} SET created_at=created_at-?,dispatched_at=dispatched_at-?`).run(ms, ms);
  f.get = async (values, token) => ownerRecovery(new Request(ORIGIN + PATH + (values ? '?' + new URLSearchParams(values) : ''),
    { headers: { 'Cf-Access-Jwt-Assertion': token ?? await jwt() } }), f.root);
  f.post = async (values, { origin = ORIGIN, token } = {}) => ownerRecovery(new Request(ORIGIN + PATH, { method: 'POST',
    headers: { 'Cf-Access-Jwt-Assertion': token ?? await jwt(), ...(origin == null ? {} : { Origin: origin }),
      'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(values) }), f.root);
  f.preview = async query => {
    const response = await f.get(query), html = await response.text();
    assert.equal(response.status, 200, html);
    const values = { ...hidden(html), confirm: 'yes' };
    assert.ok(values.preview);
    return { html, values };
  };
  // An owned thread whose one write timed out: the fence now blocks every further write.
  f.uncertainWrite = async () => {
    await claimOwnership(f.a, f.ga, mutationProof(f.wa, 'claim'), ITEM);
    await assert.rejects(runOwnedMutation(f.a, f.ga, mutationProof(f.wa, 'write_one'), ITEM, comment('write_one'), timeout,
      () => ({ outcome: 'applied' })), e => e.reason === 'ownership_operation_uncertain');
    assert.equal(f.operation().state, 'uncertain');
    return f.operation();
  };
  f.uncertainCreate = async () => {
    const result = await runOwnedCreation(f.a, f.ga, creationProof(f.wa, 'create_one'), createThread(), timeout);
    assert.equal(result.structuredContent.bridge_creation.state, 'uncertain');
    return f.creation();
  };
  return f;
}
const opQuery = (row, outcome = 'not_applied') => ({ resolve_kind: 'operation', resolve_id: row.id, outcome });
const createQuery = (row, outcome = 'not_applied', created_id = '') => ({ resolve_kind: 'creation', resolve_id: row.id, outcome,
  ...(created_id ? { created_id } : {}) });

test('the owner view lists only old-enough uncertain writes and creates, with no secrets', async t => {
  const f = await fixture(t), op = await f.uncertainWrite();
  await f.uncertainCreate();
  let html = await (await f.get()).text();
  assert.match(html, /Unresolved writes/);
  assert.equal(html.includes(op.id), false, 'a too-recent write is not offered');
  assert.match(html, /2 more started less than ten minutes ago/);
  f.age('ownership_operations');
  html = await (await f.get()).text();
  assert.ok(html.includes('value="' + op.id + '"'));
  assert.match(html, /messages\.send/);
  assert.match(html, /1 more started less than ten minutes ago/);
  f.age('ownership_creations');
  html = await (await f.get()).text();
  assert.ok(html.includes('value="' + f.creation().id + '"'));
  assert.match(html, /ID of the created item/);
  for (const secret of [f.ga, f.gb, f.wa.worker_token, 'PRIVATE BODY', 'PRIVATE CREATE PROMPT', f.a.CAPY_API_KEY, op.token_hash])
    assert.equal(html.includes(secret), false);
  assert.equal(f.operation().state, 'uncertain', 'listing never mutates');
  assert.equal(f.capy.requests.length, 0);
});

test('a reviewed and confirmed decision releases the write fence without repeating the write', async t => {
  const f = await fixture(t), op = await f.uncertainWrite();
  f.age('ownership_operations');
  await assert.rejects(offerOwnershipHandoff(f.a, f.ga, mutationProof(f.wa), ITEM,
    { request_id: 'h1', target_identity_id: 'tundra', target_worker_id: f.wb.worker_id }));
  const { html, values } = await f.preview(opQuery(op));
  assert.match(html, /did not reach Capy/);
  assert.equal(f.operation().state, 'uncertain', 'the preview does not mutate');
  const result = await f.post(values);
  assert.equal(result.status, 200);
  assert.match(await result.text(), /Decision recorded/);
  const settled = f.operation();
  assert.equal(settled.state, 'not_applied');
  assert.ok(settled.outcome_hash && settled.settled_at);
  assert.deepEqual(f.logs.map(line => JSON.parse(line)).filter(entry => entry.event === 'owner_resolution'),
    [{ event: 'owner_resolution', kind: 'operation', outcome: 'not_applied', resolution: 'owner_resolved' }]);
  assert.equal(f.capy.requests.length, 0, 'no Capy request of any kind');
  assert.equal((await f.post(values)).status, 409, 'a replayed preview cannot settle again');
  // The item is writable again, but only through a new request: the old one is never retried.
  let executions = 0;
  const again = await runOwnedMutation(f.a, f.ga, mutationProof(f.wa, 'write_one'), ITEM, comment('write_one'),
    async () => { executions++; }, () => ({ outcome: 'applied' }));
  assert.equal(again.duplicate, true); assert.equal(executions, 0);
  const fresh = await runOwnedMutation(f.a, f.ga, mutationProof(f.wa, 'write_two'), ITEM, comment('write_two'),
    async () => { executions++; return { ok: true }; }, () => ({ outcome: 'applied' }));
  assert.equal(fresh.ownership.state, 'applied'); assert.equal(executions, 1);
});

test('the owner may record a write as applied; handoff is possible afterwards', async t => {
  const f = await fixture(t), op = await f.uncertainWrite();
  f.age('ownership_operations');
  const { values } = await f.preview(opQuery(op, 'applied'));
  assert.equal((await f.post(values)).status, 200);
  assert.equal(f.operation().state, 'applied');
  assert.equal((await offerOwnershipHandoff(f.a, f.ga, mutationProof(f.wa), ITEM,
    { request_id: 'h1', target_identity_id: 'tundra', target_worker_id: f.wb.worker_id })).state, 'offered');
});

test('too-recent rows are refused at preview, at commit and in the database guard', async t => {
  const f = await fixture(t), op = await f.uncertainWrite();
  const early = await f.get(opQuery(op));
  assert.equal(early.status, 409);
  assert.match(await early.text(), /Too recent/);
  f.age('ownership_operations');
  const { values } = await f.preview(opQuery(op));
  f.age('ownership_operations', -(OWNER_RESOLUTION_MIN_AGE_MS + 60_000));
  assert.equal((await f.post(values)).status, 409);
  assert.equal(f.operation().state, 'uncertain');
  await assert.rejects(ownerResolveUncertainMutation(f.root, f.root.OWNERSHIP_NAMESPACE, { operation_id: op.id,
    updated_at: op.updated_at, resource_kind: 'thread', resource_id: ITEM.id, epoch: 1 },
  { outcome: 'not_applied', owner: 'x', valid_until: Date.now() + 60_000 }), e => e instanceof OwnershipError && e.reason === 'ownership_resolution_refused');
  assert.equal(f.operation().state, 'uncertain');
});

for (const state of ['admitted', 'dispatched', 'applied', 'not_applied']) test(`a ${state} row is never resolved, even with an approved preview`, async t => {
  const f = await fixture(t), op = await f.uncertainWrite();
  f.age('ownership_operations');
  const { values } = await f.preview(opQuery(op));
  f.root.DB.raw.prepare('UPDATE ownership_operations SET state=? WHERE id=?').run(state, op.id);
  assert.equal((await f.get(opQuery(op))).status, 409);
  assert.equal((await f.post(values)).status, 409);
  assert.equal(f.operation().state, state);
  assert.equal(f.operation().outcome_hash, op.outcome_hash);
});

test('a row settled and made uncertain again after review needs a fresh review', async t => {
  const f = await fixture(t), op = await f.uncertainWrite();
  f.age('ownership_operations');
  const { values } = await f.preview(opQuery(op));
  f.root.DB.raw.prepare('UPDATE ownership_operations SET updated_at=updated_at+1 WHERE id=?').run(op.id);
  assert.equal((await f.post(values)).status, 409);
  assert.equal(f.operation().state, 'uncertain');
});

test('cross-origin, unconfirmed, altered, non-owner and recovery-audience posts cannot record a decision', async t => {
  const f = await fixture(t), op = await f.uncertainWrite();
  f.age('ownership_operations');
  const { values } = await f.preview(opQuery(op));
  for (const origin of ['https://evil.example', 'null', null]) assert.equal((await f.post(values, { origin })).status, 403);
  assert.equal((await f.post({ ...values, confirm: 'no' })).status, 400);
  assert.equal((await f.post({ ...values, outcome: 'applied' })).status, 400);
  assert.equal((await f.post({ ...values, resource_id: ITEM.id })).status, 400);
  assert.equal((await f.post(values, { token: await jwt({ email: 'stranger@example.com' }) })).status, 403);
  assert.equal((await f.get(opQuery(op), await jwt({ email: 'stranger@example.com' }))).status, 403);
  const recoveryShaped = { resource_kind: 'thread', resource_id: ITEM.id, expected_epoch: '1', target_worker_id: f.wb.worker_id,
    preview: values.preview, confirm: 'yes' };
  assert.equal((await f.post(recoveryShaped)).status, 400, 'a resolution preview is not a recovery preview');
  assert.equal(f.operation().state, 'uncertain');
});

test('an uncertain create the owner marks as not created releases the project without an owner', async t => {
  const f = await fixture(t), row = await f.uncertainCreate();
  await assert.rejects(claimOwnership(f.b, f.gb, mutationProof(f.wb), { kind: 'thread', id: 'thread_other', project_id: PROJECT }));
  f.age('ownership_creations');
  const { values } = await f.preview(createQuery(row));
  assert.equal((await f.post(values)).status, 200);
  const settled = f.creation();
  assert.deepEqual([settled.state, settled.failure_code, settled.resource_id], ['not_applied', 'owner_resolved', null]);
  assert.ok(settled.evidence_hash);
  assert.equal(f.capy.requests.length, 0);
  assert.equal((await claimOwnership(f.b, f.gb, mutationProof(f.wb), { kind: 'thread', id: 'thread_other', project_id: PROJECT })).owned, true);
  let calls = 0;
  const repeat = await runOwnedCreation(f.a, f.ga, creationProof(f.wa, 'create_one'), createThread(), async () => { calls++; });
  assert.equal(calls, 0, 'the same request is never retried');
  assert.equal(repeat.structuredContent.bridge_creation.state, 'not_applied');
});

test('an uncertain create the owner marks as created binds the Capy-verified item to its creator', async t => {
  const f = await fixture(t), row = await f.uncertainCreate();
  f.age('ownership_creations');
  assert.equal((await f.get(createQuery(row, 'applied'))).status, 400, 'created needs the item ID');
  assert.equal((await f.get(createQuery(row, 'not_applied', 'thread_created'))).status, 400);
  const { html, values } = await f.preview(createQuery(row, 'applied', 'thread_created'));
  assert.match(html, /thread_created/);
  assert.ok(f.capy.requests.length >= 1);
  assert.ok(f.capy.requests.every(r => r.auth === 'Bearer ' + f.a.CAPY_API_KEY), 'read with the creating connection');
  assert.equal((await f.post(values)).status, 200);
  const settled = f.creation();
  assert.deepEqual([settled.state, settled.failure_code, settled.resource_id], ['applied', 'owner_resolved', 'thread_created']);
  const owner = await ownershipRecord(f.b, { kind: 'thread', id: 'thread_created' });
  assert.deepEqual([owner.owner_identity_id, owner.owner_worker_id, owner.epoch], ['chatgpt', f.wa.worker_id, 1]);
  const next = await runOwnedCreation(f.a, f.ga, creationProof(f.wa, 'create_two'), createThread('k2'),
    async () => ({ structuredContent: { id: 'thread_next', projectId: PROJECT } }));
  assert.equal(next.structuredContent.bridge_creation.state, 'applied', 'new work in the project is allowed again');
});

test('a created item outside the project, unknown to Capy, or already owned is refused without partial binding', async t => {
  const f = await fixture(t), row = await f.uncertainCreate();
  f.age('ownership_creations');
  f.capy.item = { id: 'thread_created', projectId: 'project_elsewhere' };
  assert.equal((await f.get(createQuery(row, 'applied', 'thread_created'))).status, 409);
  f.capy.item = { id: 'thread_created', projectId: PROJECT }; f.capy.status = 404;
  assert.equal((await f.get(createQuery(row, 'applied', 'thread_created'))).status, 409);
  delete f.capy.status;
  f.root.DB.raw.prepare(`INSERT INTO ownership_resources VALUES('capy_org_fixture','thread','thread_owned','thread_owned',?,'tundra',?,?,1,1,1)`)
    .run(PROJECT, f.gb, f.wb.worker_id);
  f.capy.item = { id: 'thread_owned', projectId: PROJECT };
  const owned = await f.get(createQuery(row, 'applied', 'thread_owned'));
  assert.equal(owned.status, 409);
  assert.match(await owned.text(), /already has an owner/);
  // An item claimed between review and commit aborts the whole binding.
  f.capy.item = { id: 'thread_created', projectId: PROJECT };
  const { values } = await f.preview(createQuery(row, 'applied', 'thread_created'));
  const batch = f.root.DB.batch;
  f.root.DB.batch = statements => {
    f.root.DB.raw.prepare(`INSERT INTO ownership_resources VALUES('capy_org_fixture','thread','thread_created','thread_created',?,'tundra',?,?,1,1,1)`)
      .run(PROJECT, f.gb, f.wb.worker_id);
    return batch(statements);
  };
  assert.equal((await f.post(values)).status, 409);
  f.root.DB.batch = batch;
  assert.equal(f.creation().state, 'uncertain');
  assert.equal((await ownershipRecord(f.b, { kind: 'thread', id: 'thread_created' })).owner_worker_id, f.wb.worker_id);
});
